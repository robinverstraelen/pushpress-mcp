import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const BODY_LIMIT = 1024 * 1024;

const digest = (value: string) => createHash("sha256").update(value).digest();

function reply(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    // Keep draining so the client can read the 413.
    if (size <= BODY_LIMIT) chunks.push(chunk);
  }
  return size > BODY_LIMIT ? null : Buffer.concat(chunks).toString();
}

export function serveHttp(makeServer: () => McpServer, env: NodeJS.ProcessEnv) {
  const token = env.MCP_AUTH_TOKEN ?? "";
  if (token.length < 32) throw new Error("MCP_AUTH_TOKEN must be set to at least 32 characters.");
  const expected = digest(`Bearer ${token}`);
  const host = env.HOST || "127.0.0.1";
  const port = Number(env.PORT || 8787);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = req.url?.split("?")[0];
    if (path === "/healthz") return void res.writeHead(200, { "content-type": "text/plain" }).end("ok");
    if (path !== "/mcp") return reply(res, 404, "Not found");
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), expected))
      return reply(res, 401, "Unauthorized", { "www-authenticate": "Bearer" });
    if (req.method !== "POST") return reply(res, 405, "Method not allowed", { allow: "POST" });
    const raw = await readBody(req);
    if (raw === null) return reply(res, 413, "Request body too large");
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return reply(res, 400, "Parse error");
    }
    const server = makeServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  const http = createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(error);
      if (!res.headersSent) reply(res, 500, "Internal error");
      else res.end();
    });
  });
  http.listen(port, host, () => {
    const address = http.address();
    const bound = typeof address === "object" && address ? address.port : port;
    console.error(`pushpress-mcp listening on http://${host}:${bound}/mcp`);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));
}
