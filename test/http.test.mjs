import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { klass, run, setup } from "./fake.mjs";

const TOKEN = "t".repeat(32);

async function start(t) {
  const context = await setup(t);
  const { child } = run(["http"], context.env({ MCP_AUTH_TOKEN: TOKEN, PORT: "0" }));
  t.after(() => child.kill());
  const [line] = await once(child.stderr, "data");
  return { ...context, base: /http:\/\/[\d.]+:\d+/.exec(line)[0] };
}

const post = (base, body, headers = {}) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${TOKEN}`,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("http refuses to start without a long enough token", async (t) => {
  const { env } = await setup(t);
  for (const MCP_AUTH_TOKEN of ["", "short"]) {
    const { code, stderr } = await run(["http"], env({ MCP_AUTH_TOKEN, PORT: "0" })).exit;
    assert.equal(code, 1);
    assert.match(stderr, /at least 32 characters/);
  }
});

test("http serves stateless calls without a protocol version header", async (t) => {
  const { base, fake } = await start(t);
  fake.add(klass("c", "2031-06-02T07:00"));

  const init = await post(base, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "grok", version: "1" } },
  });
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("mcp-session-id"), null);

  for (const id of [2, 3]) {
    const response = await post(base, {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "list_classes", arguments: { from: "2031-06-02" } },
    });
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal((await response.json()).result.structuredContent.classes[0].id, "c");
  }
  assert.equal(fake.state.logins, 1);
});

test("http rejects bad tokens, other methods and large bodies", async (t) => {
  const { base } = await start(t);
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };

  for (const authorization of ["", "Bearer wrong", TOKEN]) assert.equal((await post(base, ping, { authorization })).status, 401);
  for (const method of ["GET", "DELETE"]) {
    const response = await fetch(`${base}/mcp`, { method, headers: { authorization: `Bearer ${TOKEN}` } });
    assert.equal(response.status, 405);
  }
  assert.equal((await post(base, "x".repeat(1024 * 1024 + 1))).status, 413);
  assert.equal((await post(base, "{")).status, 400);
  assert.equal((await post(base, ping)).status, 200);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
});
