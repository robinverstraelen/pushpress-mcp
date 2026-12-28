import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

const Session = z.object({
  clientUuid: z.string(),
  userUuid: z.string(),
  company: z.string(),
  subdomain: z.string(),
  accessToken: z.string(),
  email: z.string(),
});
export type Session = z.infer<typeof Session>;

const DEFAULT_DIR = join(homedir(), ".config", "pushpress-mcp");

export const sessionPath = (env: NodeJS.ProcessEnv): string =>
  env.PUSHPRESS_SESSION_FILE || join(DEFAULT_DIR, "session.json");

export async function loadSession(path: string): Promise<Session | undefined> {
  try {
    return Session.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`pushpress-mcp: ignoring unreadable session file ${path}`);
    return undefined;
  }
}

export async function saveSession(path: string, session: Session): Promise<void> {
  const dir = dirname(path);
  const created = await mkdir(dir, { recursive: true, mode: 0o700 });
  // Leave the permissions of a directory we did not make alone, except our own.
  if (created || dir === DEFAULT_DIR) await chmod(dir, 0o700);
  const temp = `${path}.${process.pid}.tmp`;
  await rm(temp, { force: true });
  await writeFile(temp, JSON.stringify(Session.parse(session)), { mode: 0o600, flag: "wx" });
  await rename(temp, path);
}

export function isExpired(accessToken: string, now: number): boolean {
  try {
    const { exp } = JSON.parse(Buffer.from(accessToken.split(".")[1]!, "base64url").toString());
    return typeof exp === "number" && exp * 1000 <= now;
  } catch {
    // Not a readable JWT. The server decides.
    return false;
  }
}
