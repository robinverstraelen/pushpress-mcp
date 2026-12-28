#!/usr/bin/env node
// Validate GraphQL documents against the live PushPress schema without an account.
// Usage: node scripts/check-schema.mjs operations.graphql
// The server validates a document before it reads variables or the token. We send no token
// and no variables, so a valid operation stops at a variable or auth error and never runs.
import { readFile } from "node:fs/promises";

const documents = (await readFile(process.argv[2], "utf8")).split("\n\n# ---\n\n");
let failed = 0;

async function check(query) {
  const name = /^(?:query|mutation) (\w+)/.exec(query)[1];
  const response = await fetch("https://api.pushpress.com/v2/graph/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const { errors = [] } = await response.json();
  const invalid = errors.filter((e) => e.extensions?.code === "GRAPHQL_VALIDATION_FAILED");
  if (invalid.length) failed++;
  const detail = (invalid.length ? invalid : errors).map((e) => e.message.trim()).join(" | ");
  console.log(`${invalid.length ? "INVALID" : "ok     "} ${name}  ${detail.slice(0, 220)}`);
}

for (let i = 0; i < documents.length; i += 4) await Promise.all(documents.slice(i, i + 4).map(check));
console.log(`${documents.length - failed}/${documents.length} valid`);
process.exitCode = failed ? 1 : 0;
