import assert from "node:assert/strict";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { test } from "node:test";
import { EMAIL, jwt, PASSWORD, run, setup } from "./fake.mjs";

const mode = async (path) => (await stat(path)).mode & 0o777;
const noCredentials = { PUSHPRESS_EMAIL: "", PUSHPRESS_PASSWORD: "" };

test("logging in stores a private session without the password", async (t) => {
  const { connect, sessionFile, fake } = await setup(t);
  await (await connect()).ok("get_membership");

  assert.equal(await mode(sessionFile), 0o600);
  assert.equal(await mode(dirname(sessionFile)), 0o700);
  assert.doesNotMatch(await readFile(sessionFile, "utf8"), new RegExp(PASSWORD));
  await (await connect(noCredentials)).ok("get_membership");
  assert.equal(fake.state.logins, 1);
});

for (const [label, token] of [
  ["an expired JWT", jwt(1)],
  ["a token PushPress rejects", jwt(4_000_000_000, "revoked")],
]) {
  test(`${label} triggers exactly one new login`, async (t) => {
    const { connect, sessionFile, storeSession, fake } = await setup(t);
    await mkdir(dirname(sessionFile), { recursive: true });
    await storeSession({ accessToken: token });
    const mcp = await connect();

    await Promise.all([mcp.ok("list_events", { from: "2031-05-01", to: "2031-05-02" }), mcp.ok("list_my_reservations")]);

    assert.equal(fake.state.logins, 1);
  });
}

test("a stored session for another email is ignored", async (t) => {
  const { connect, sessionFile, storeSession, fake } = await setup(t);
  await mkdir(dirname(sessionFile), { recursive: true });
  const accessToken = jwt(4_000_000_000, "other");
  fake.state.validTokens.add(accessToken);
  await storeSession({ accessToken, email: "someone@else.example" });

  await (await connect()).ok("list_my_reservations");

  assert.equal(fake.state.logins, 1);
});

test("without credentials the server starts and says how to log in", async (t) => {
  const { connect } = await setup(t);
  const mcp = await connect(noCredentials);
  assert.match(await mcp.fail("list_classes"), /pushpress-mcp login/);
});

test("a wrong password is named as such", async (t) => {
  const { connect } = await setup(t);
  const mcp = await connect({ PUSHPRESS_PASSWORD: "nope" });
  assert.match(await mcp.fail("get_membership"), /rejected the email or password for me@example.com/);
});

test("several gyms need PUSHPRESS_GYM", async (t) => {
  const { connect, fake } = await setup(t);
  fake.state.gyms = ["cfsuper7", "otherbox"];

  assert.match(await (await connect()).fail("get_membership"), /PUSHPRESS_GYM.*cfsuper7.*otherbox/);
  const picked = await (await connect({ PUSHPRESS_GYM: "otherbox" })).ok("get_membership");
  assert.equal(picked.gym, "Gym otherbox");
});

test("pushpress-mcp login stores a session and prints nothing on stdout", async (t) => {
  const { env, sessionFile, fake } = await setup(t);
  fake.state.gyms = ["cfsuper7", "otherbox"];

  const { code, stdout, stderr } = await run(["login"], env(noCredentials), `${EMAIL}\n${PASSWORD}\notherbox\n`).exit;

  assert.equal(code, 0, stderr);
  assert.equal(stdout, "");
  assert.doesNotMatch(stderr, new RegExp(PASSWORD));
  assert.equal(JSON.parse(await readFile(sessionFile, "utf8")).subdomain, "otherbox");
  assert.equal(await mode(sessionFile), 0o600);
});
