import { readFileSync } from "node:fs";
import { z } from "zod";
import { isExpired, loadSession, saveSession, sessionPath, type Session } from "./session.js";

const LOG_IN = "Run `pushpress-mcp login`, or set PUSHPRESS_EMAIL and PUSHPRESS_PASSWORD.";

export class PushPressError extends Error {
  /** True when the message is PushPress's own wording for refusing a request. */
  readonly fromServer: boolean;
  constructor(message: string, options: { fromServer?: boolean } = {}) {
    super(message);
    this.fromServer = options.fromServer ?? false;
  }
}

class AuthRejected extends PushPressError {}

const documents = new Map(
  readFileSync(new URL("../operations.graphql", import.meta.url), "utf8")
    .split("\n\n# ---\n\n")
    .map((document) => {
      const [, type, name] = /^(query|mutation) (\w+)/.exec(document)!;
      return [name!, { query: document, isMutation: type === "mutation" }] as const;
    }),
);

const Gym = z.object({
  clientUuid: z.string(),
  userUuid: z.string(),
  company: z.string(),
  subdomain: z.string(),
  accessToken: z.string(),
});

export interface Config {
  baseUrl: string;
  timeoutMs: number;
  sessionFile: string;
  email?: string;
  password?: string;
  gym?: string;
}

export function configFromEnv(env: NodeJS.ProcessEnv): Config {
  return {
    baseUrl: (env.PUSHPRESS_API_URL || "https://api.pushpress.com").replace(/\/+$/, ""),
    timeoutMs: Number(env.PUSHPRESS_TIMEOUT_MS) || 20_000,
    sessionFile: sessionPath(env),
    email: env.PUSHPRESS_EMAIL || undefined,
    password: env.PUSHPRESS_PASSWORD || undefined,
    gym: env.PUSHPRESS_GYM || undefined,
  };
}

/** Returns one session candidate per gym the account belongs to. */
export async function login(config: Config, email: string, password: string): Promise<Session[]> {
  let response: Response;
  let body: string;
  try {
    response = await fetch(`${config.baseUrl}/v2/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: email, password }),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    body = await response.text();
  } catch {
    throw new PushPressError("Could not reach PushPress to log in. Try again shortly.");
  }
  if (response.status === 401)
    throw new PushPressError(`PushPress rejected the email or password for ${email}. Check them, then log in again.`);
  if (!response.ok) throw new PushPressError(`PushPress login failed with HTTP ${response.status}. Try again shortly.`);
  const parsed = z.object({ clients: z.array(Gym) }).safeParse(parseJson(body));
  if (!parsed.success || parsed.data.clients.length === 0)
    throw new PushPressError("PushPress login returned no gym for this account.");
  return parsed.data.clients.map((gym) => ({ ...gym, email }));
}

export function pickGym(gyms: Session[], wanted: string | undefined): Session {
  const match = wanted ? gyms.find((g) => g.subdomain === wanted) : gyms.length === 1 ? gyms[0] : undefined;
  if (match) return match;
  const choices = gyms.map((g) => `${g.subdomain} (${g.company})`).join(", ");
  throw new PushPressError(`Set PUSHPRESS_GYM to one of your gyms: ${choices}.`);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const GraphqlBody = z.object({
  data: z.unknown().optional(),
  errors: z
    .array(z.object({ message: z.string(), extensions: z.object({ code: z.string().optional() }).nullish() }))
    .nullish(),
});

export class PushPressApi {
  #session?: Session;
  #rejectedToken?: string;
  #pendingLogin?: Promise<Session>;
  readonly #timezones = new Map<string, string>();

  constructor(readonly config: Config) {}

  async session(): Promise<Session> {
    if (this.#session && this.#usable(this.#session)) return this.#session;
    const stored = await loadSession(this.config.sessionFile);
    // Another call may have logged in while the file was being read.
    if (this.#session && this.#usable(this.#session)) return this.#session;
    if (stored && this.#usable(stored)) return (this.#session = stored);
    const { email, password } = this.config;
    if (email && password) {
      this.#pendingLogin ??= this.#logIn(email, password).finally(() => (this.#pendingLogin = undefined));
      return this.#pendingLogin;
    }
    throw new PushPressError(`${stored ? "Your PushPress session no longer works" : "Not logged in to PushPress"}. ${LOG_IN}`);
  }

  #usable(session: Session): boolean {
    const { email, gym } = this.config;
    return (
      session.accessToken !== this.#rejectedToken &&
      !isExpired(session.accessToken, Date.now()) &&
      (!email || session.email.toLowerCase() === email.toLowerCase()) &&
      (!gym || session.subdomain === gym)
    );
  }

  async #logIn(email: string, password: string): Promise<Session> {
    const session = pickGym(await login(this.config, email, password), this.config.gym);
    this.#session = session;
    this.#rejectedToken = undefined;
    await saveSession(this.config.sessionFile, session).catch((error: Error) =>
      console.error(`pushpress-mcp: could not store the session: ${error.message}`),
    );
    return session;
  }

  /** Runs `call`, and once more with a fresh session if PushPress rejects the token. */
  async #authed<T>(call: (session: Session) => Promise<T>): Promise<T> {
    const session = await this.session();
    try {
      return await call(session);
    } catch (error) {
      if (!(error instanceof AuthRejected)) throw error;
      this.#rejectedToken = session.accessToken;
      if (this.#session?.accessToken === session.accessToken) this.#session = undefined;
      return call(await this.session());
    }
  }

  async query<T>(name: string, variables: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    const document = documents.get(name);
    if (!document) throw new Error(`No GraphQL operation named ${name}`);
    const data = await this.#authed((session) => this.#graphql(session, name, document, variables));
    const parsed = schema.safeParse(data);
    if (parsed.success) return parsed.data;
    const where = parsed.error.issues[0]?.path.join(".") || "the top level";
    throw new PushPressError(
      `PushPress answered ${name} in an unexpected shape at ${where}.` +
        (document.isMutation ? " The change may have been made. Check your reservations or scores." : ""),
    );
  }

  async #graphql(
    session: Session,
    name: string,
    { query, isMutation }: { query: string; isMutation: boolean },
    variables: Record<string, unknown>,
  ): Promise<unknown> {
    // A mutation whose answer never arrived may still have run, so it must not be sent again.
    const lost = (what: string) =>
      new PushPressError(
        isMutation
          ? `${what}, so the outcome of ${name} is unknown. Do not retry yet. Check list_my_reservations (or the leaderboard for scores) first.`
          : `${what}. Try again shortly.`,
      );
    let status: number;
    let text: string;
    try {
      const response = await fetch(`${this.config.baseUrl}/v2/graph/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      status = response.status;
      text = await response.text();
    } catch {
      throw lost("PushPress did not answer in time or the connection failed");
    }
    const rejected = () => new AuthRejected(`PushPress rejected the session. ${LOG_IN}`);
    if (status === 401) throw rejected();
    const body = GraphqlBody.safeParse(parseJson(text));
    const error = body.success ? body.data.errors?.[0] : undefined;
    if (error) {
      const code = error.extensions?.code;
      if (code === "UNAUTHENTICATED" || (code === "FORBIDDEN" && /valid token/i.test(error.message))) throw rejected();
      if (status < 500) throw new PushPressError(error.message.trim(), { fromServer: true });
    }
    if (!body.success || status >= 300 || body.data.data == null) throw lost(`PushPress answered HTTP ${status} without a result`);
    return body.data.data;
  }

  /** The gym's IANA timezone. */
  async timezone(): Promise<string> {
    return this.#authed(async (session) => {
      const known = this.#timezones.get(session.clientUuid);
      if (known) return known;
      let response: Response;
      let text: string;
      try {
        response = await fetch(`${this.config.baseUrl}/v2/client/client/${encodeURIComponent(session.clientUuid)}`, {
          headers: { authorization: `Bearer ${session.accessToken}` },
          signal: AbortSignal.timeout(this.config.timeoutMs),
        });
        text = await response.text();
      } catch {
        throw new PushPressError("Could not reach PushPress for the gym details. Try again shortly.");
      }
      if (response.status === 401 || response.status === 403)
        throw new AuthRejected(`PushPress rejected the session. ${LOG_IN}`);
      const Zone = z.object({ timezone: z.string() });
      const parsed = z.union([Zone, z.object({ data: Zone }).transform((b) => b.data)]).safeParse(parseJson(text));
      if (!response.ok || !parsed.success)
        throw new PushPressError(`PushPress did not return the gym's timezone (HTTP ${response.status}).`);
      this.#timezones.set(session.clientUuid, parsed.data.timezone);
      return parsed.data.timezone;
    });
  }
}
