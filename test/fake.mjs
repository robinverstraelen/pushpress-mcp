// A stand-in for api.pushpress.com, plus helpers that drive the built server through a real MCP client.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));
export const EMAIL = "me@example.com";
export const PASSWORD = "correct horse";
export const ME = "user-me";

const documents = new Map(
  (await readFile(new URL("../operations.graphql", import.meta.url), "utf8"))
    .split("\n\n# ---\n\n")
    .map((d) => [/^\w+ (\w+)/.exec(d)[1], d]),
);

export const jwt = (exp, n = 0) => `h.${Buffer.from(JSON.stringify({ exp, n })).toString("base64url")}.s`;

export const plan = (id, over = {}) => ({
  subscriptionUuid: id,
  status: "active",
  plan: id,
  currentPeriodUsage: { limit: -1, period: "month", checkins: 3 },
  planObject: { uuid: `p-${id}`, name: `Plan ${id}`, allowCheckins: true, acceptedTypeUuids: [] },
  ...over,
});

export const registration = (userUuid, name, status, waitlistPriority = null) => ({
  uuid: `res-${userUuid}`,
  userUuid,
  name,
  status,
  waitlistPriority,
  image: "https://images.example/face.jpg",
  registrationTimestamp: 1,
});

/** `start` is the gym's wall clock as "YYYY-MM-DDTHH:mm". */
export function klass(uuid, start, over = {}) {
  const end = new Date(Date.parse(`${start}:00Z`) + 3_600_000).toISOString();
  return {
    uuid,
    title: "CrossFit",
    description: "WOD",
    price: null,
    attendanceCap: 12,
    spotsAvailable: 5,
    registrationStartOffset: 0,
    registrationEndOffset: 0,
    registrationLateCancelOffset: -60,
    start: `${start}:00.000Z`,
    end,
    typeUuid: "type-cf",
    registrations: [],
    ...over,
  };
}

const coach = { userUuid: "coach", firstName: "Sam", lastName: "Coach", primaryImage: "https://images.example/c.jpg" };

export async function fakePushPress() {
  const state = {
    timezone: "Europe/Brussels",
    classes: new Map(),
    plans: [plan("sub-1")],
    documents: [],
    part: { workoutPartUid: "part-1", scoreType: "Weight", title: "Back squat", rawUnit: "METRIC" },
    logins: 0,
    validTokens: new Set(),
    calls: [],
    /** Operations whose answer is withheld after they have taken effect. */
    hang: new Set(),
    gyms: ["cfsuper7"],
  };
  const calls = (name) => state.calls.filter((c) => c.name === name);
  const held = (c) => c.registrations.filter((r) => r.userUuid === ME && !/cancel/.test(r.status));
  const mutateReservation = (id, status) => {
    for (const c of state.classes.values())
      for (const r of held(c)) if (r.uuid === id) return ((r.status = status), { uuid: id });
    throw new Error("Reservation not found");
  };
  const add = (v, status) => {
    state.classes.get(v.calendarItemUuid).registrations.push(registration(ME, "Me Member", status, 0));
    return { uuid: `res-${ME}` };
  };
  const detail = (c) => ({
    ...c,
    registrationStartOffsetInMins: c.registrationStartOffset,
    registrationEndOffsetInMins: c.registrationEndOffset,
    rawStartTime: c.start,
    rawEndTime: c.end,
    location: { name: "Main box" },
    mainCoach: coach,
    type: { uuid: c.typeUuid, name: "CrossFit" },
  });

  const operations = {
    GetProfiles: () => ({
      profile: {
        clientUserUuid: "client-user-me",
        userUuid: ME,
        email: EMAIL,
        phone: 32470000000,
        address1: "Secret Street 1",
        firstName: "Me",
        lastName: "Member",
        subscriptions: state.plans,
        linkedAccounts: [{ firstName: "Kid", lastName: "Member", email: "kid@example.com" }],
      },
    }),
    GetClasses: ({ classDate }) => ({
      classes: [...state.classes.values()]
        .filter((c) => c.start.startsWith(classDate))
        .map((c) => ({ ...detail(c), startTime: c.start, endTime: c.end, classType: "CrossFit" })),
    }),
    GetClass: ({ classId }) => ({ getClass: state.classes.has(classId) ? detail(state.classes.get(classId)) : null }),
    GetUpcomingReservations: () => ({
      reservations: [...state.classes.values()].flatMap((c) =>
        held(c).map((r) => ({
          id: 7,
          uuid: r.uuid,
          reservationTitle: c.title,
          calendarItemUuid: c.uuid,
          user: ME,
          clientUserUuid: null,
          waitlisted: r.status === "waitlisted",
          rawStatus: r.status,
          rawStartTime: c.start,
          rawEndTime: c.end,
        })),
      ),
    }),
    GetDocuments: () => ({ documents: state.documents }),
    CreateReservation: (v) => ({ createReservation: add(v, "reserved") }),
    JoinWaitlist: (v) => ({ joinWaitlist: add(v, "waitlisted") }),
    CancelReservation: (v) => ({ cancelReservation: mutateReservation(v.reservationId, "cancelled") }),
    RemoveFromWaitlist: (v) => ({ removeFromWaitlist: mutateReservation(v.reservationId, "cancelled") }),
    CheckIn: (v) => ({ checkin: mutateReservation(v.reservationId, "checkedin") }),
    GetWorkoutTypes: () => ({ workoutTypes: [{ name: "CrossFit", uid: "11" }, { name: "Open gym", uid: "12" }] }),
    GetWorkoutOfDay: ({ classTypeId }) => ({
      workoutOfDay:
        classTypeId === "11" ? [{ workoutUid: "w-1", classTypeId: 11, title: "Monday", parts: [state.part] }] : [],
    }),
    GetWorkoutPart: () => ({ workoutPart: state.part }),
    GetWorkoutScores: () => ({
      workoutGetScores: {
        scores: [{ id: 1, athleteDisplayName: "Ann A", primaryScore: 12, secondaryScore: 5, division: "Rx", mine: false }],
      },
    }),
    WorkoutLogScore: (v) => ({ workoutLogScore: { id: 2, division: v.division, ...v.sets[0], sets: v.sets } }),
    UserScoreHistory: () => ({
      scoreHistory: [{ primaryScore: 5, secondaryScore: 100, scoreType: "Weight", measurementUnit: "METRIC", workoutDateRaw: "2026-01-02T00:00:00.000Z" }],
    }),
    GetBenchmarkWorkouts: () => ({ benchmarks: [{ workoutUid: "fran", title: "Fran" }] }),
    GetEvents: () => ({
      events: [{ uuid: "e1", title: "Throwdown", startTime: "2031-05-01T10:00:00.000Z", endTime: "2031-05-01T12:00:00.000Z", registrations: [{ userUuid: ME }] }],
    }),
    GetAttendances: () => ({ attendances: [{ type: "class", title: "CrossFit", startTime: "2026-01-02T07:00:00.000Z" }] }),
    GetAttendanceStats: () => ({ getAttendanceStats: { week: 1, month: 2, year: 3, allTime: 4 } }),
    AppointmentTypes: () => ({ types: [{ uuid: "apt", name: "PT", duration: 3600 }] }),
    AppointmentHistory: () => ({ history: [] }),
    AppointmentCreditCounts: () => ({ counts: [{ appointmentTypeUuid: "apt", count: 2 }] }),
    AppointmentTypeSchedule: () => {
      throw new Error("You cannot book this appointment on this date");
    },
  };

  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    if (req.url === "/v2/auth/login") {
      const { username, password } = JSON.parse(raw);
      if (username !== EMAIL || password !== PASSWORD) return send(401, "Unauthorized");
      state.logins++;
      return send(200, {
        clients: state.gyms.map((subdomain, i) => {
          const accessToken = jwt(4_000_000_000, `${state.logins}-${i}`);
          state.validTokens.add(accessToken);
          return { clientUuid: `client-${i}`, userUuid: ME, company: `Gym ${subdomain}`, subdomain, accessToken };
        }),
      });
    }
    const authorized = state.validTokens.has(req.headers.authorization?.replace("Bearer ", ""));
    if (req.url.startsWith("/v2/client/client/"))
      return authorized ? send(200, { timezone: state.timezone }) : send(401, "Unauthorized");
    if (!authorized)
      return send(200, { errors: [{ message: "You need to provide a valid Token.", extensions: { code: "FORBIDDEN" } }] });

    const { query, variables } = JSON.parse(raw);
    const name = /^\w+ (\w+)/.exec(query)[1];
    state.calls.push({ name, variables });
    const declared = [...query.split("{")[0].matchAll(/\$(\w+): [\w[\]]+(!?)/g)];
    const bad =
      documents.get(name) !== query ||
      Object.keys(variables).some((k) => !declared.some((d) => d[1] === k)) ||
      declared.some(([, k, required]) => required && variables[k] == null);
    if (bad) return send(200, { errors: [{ message: `bad request for ${name}` }] });
    try {
      const data = operations[name](variables);
      if (!state.hang.has(name)) send(200, { data });
    } catch (error) {
      send(200, { data: null, errors: [{ message: error.message }] });
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    state,
    calls,
    url: `http://127.0.0.1:${server.address().port}`,
    add: (...classes) => classes.forEach((c) => state.classes.set(c.uuid, c)),
    close: () => (server.closeAllConnections(), server.close()),
  };
}

/** A fake gym and a temporary session file, torn down when the test ends. */
export async function setup(t) {
  const fake = await fakePushPress();
  const dir = await mkdtemp(join(tmpdir(), "pushpress-mcp-"));
  t.after(async () => {
    fake.close();
    await rm(dir, { recursive: true, force: true });
  });
  const sessionFile = join(dir, "config", "session.json");
  // Built from scratch so that real PUSHPRESS_* variables can never leak into a test.
  const env = (over = {}) => ({
    PATH: process.env.PATH,
    HOME: dir,
    TZ: "Pacific/Auckland",
    PUSHPRESS_API_URL: fake.url,
    PUSHPRESS_SESSION_FILE: sessionFile,
    PUSHPRESS_EMAIL: EMAIL,
    PUSHPRESS_PASSWORD: PASSWORD,
    ...over,
  });

  async function connect(over) {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [MAIN], env: env(over), stderr: "pipe" }));
    t.after(() => client.close());
    const raw = (name, args = {}) => client.callTool({ name, arguments: args });
    return {
      client,
      async ok(name, args) {
        const result = await raw(name, args);
        if (result.isError) throw new Error(`${name} failed: ${result.content[0].text}`);
        return result.structuredContent;
      },
      async fail(name, args) {
        const result = await raw(name, args);
        if (!result.isError) throw new Error(`${name} succeeded: ${result.content[0].text}`);
        return result.content[0].text;
      },
    };
  }

  const storeSession = (over) =>
    writeFile(
      sessionFile,
      JSON.stringify({ clientUuid: "client-0", userUuid: ME, company: "Gym", subdomain: "cfsuper7", email: EMAIL, ...over }),
    );

  return { fake, dir, sessionFile, env, connect, storeSession };
}

export const run = (args, env, input = "") => {
  const child = spawn(process.execPath, [MAIN, ...args], { env });
  let stderr = "";
  let stdout = "";
  child.stderr.on("data", (d) => (stderr += d));
  child.stdout.on("data", (d) => (stdout += d));
  child.stdin.end(input);
  return { child, exit: once(child, "close").then(([code]) => ({ code, stderr, stdout })) };
};
