#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { configFromEnv, login, pickGym, PushPressApi } from "./api.js";
import { serveHttp } from "./http.js";
import { createServerFactory } from "./server.js";
import { saveSession } from "./session.js";

/** Prompts on stderr. The second argument of `ask` hides what is typed. */
function prompter() {
  let muted = false;
  const output = new Writable({
    write(chunk, _, done) {
      if (!muted) process.stderr.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async ask(question: string, hidden = false): Promise<string> {
      process.stderr.write(question);
      muted = hidden;
      const { value, done } = await lines.next();
      muted = false;
      if (hidden) process.stderr.write("\n");
      if (done) throw new Error("Login cancelled.");
      return value;
    },
    close: () => rl.close(),
  };
}

async function loginCommand() {
  const config = configFromEnv(process.env);
  const prompt = prompter();
  try {
    const email = (await prompt.ask("PushPress email: ")).trim();
    const password = await prompt.ask("Password: ", true);
    const gyms = await login(config, email, password);
    let gym = config.gym;
    if (!gym && gyms.length > 1) {
      for (const g of gyms) console.error(`  ${g.subdomain}  ${g.company}`);
      gym = (await prompt.ask("Gym: ")).trim();
    }
    const session = pickGym(gyms, gym);
    await saveSession(config.sessionFile, session);
    console.error(`Logged in to ${session.company}. Session stored in ${config.sessionFile}.`);
  } finally {
    prompt.close();
  }
}

async function main() {
  const command = process.argv[2];
  if (command === "login") return loginCommand();
  if (command !== undefined && command !== "http") throw new Error("Usage: pushpress-mcp [http|login]");
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const makeServer = createServerFactory(new PushPressApi(configFromEnv(process.env)), version);
  if (command === "http") return serveHttp(makeServer, process.env);
  await makeServer().connect(new StdioServerTransport());
}

main().catch((error: Error) => {
  console.error(`pushpress-mcp: ${error.message}`);
  process.exit(1);
});
