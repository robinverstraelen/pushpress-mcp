#!/usr/bin/env node
// Recover every GraphQL document compiled into PushPress's member web app.
// Usage: node scripts/extract-operations.mjs [main.dart.js] > operations.graphql
import { readFile } from "node:fs/promises";

const BUNDLE_URL = "https://members.pushpress.com/main.dart.js";

// dart2js renames classes per build. If decoding fails after an app update, find
// `new A.<x>("CreateReservation",null)` and follow its references to refill this table.
const NODES = {
  cB: ([defs]) => defs.join("\n\n"),
  cH: ([name, type, vars, , selection]) =>
    `${type} ${name}${vars.length ? `(${vars.join(", ")})` : ""} ${selection}`,
  km: ([name, on, , selection]) => `fragment ${name} on ${on} ${selection}`,
  aJ: ([fields]) => `{\n${fields.join("\n").replace(/^/gm, "  ")}\n}`,
  Y: ([alias, name, args, , selection]) =>
    `${alias ? `${alias}: ` : ""}${name}${args.length ? `(${args.join(", ")})` : ""}${selection ? ` ${selection}` : ""}`,
  ml: ([name]) => `...${name}`,
  E: ([value]) => value,
  cU: ([name, value]) => `${name}: ${value}`,
  c2: ([name, value]) => `${name}: ${value}`,
  dR: ([fields]) => `{${fields.join(", ")}}`,
  cy: ([name]) => `$${name}`,
  bU: ([variable, type, fallback]) => `${variable}: ${type}${fallback ? ` = ${fallback}` : ""}`,
  aim: ([value]) => value,
  hB: ([name, nonNull]) => `${name}${nonNull ? "!" : ""}`,
  am5: ([item, nonNull]) => `[${item}]${nonNull ? "!" : ""}`,
  oZ: ([type]) => type,
  wv: ([, keyword]) => keyword,
  On: ([value]) => value,
  XI: ([value]) => value,
  anB: () => "null",
};

const path = process.argv[2];
const source = path ? await readFile(path, "utf8") : await (await fetch(BUNDLE_URL)).text();
const constants = new Map(
  [...source.matchAll(/^B\.([\w$]+)=(.*)$/gm)].map(([, name, expression]) => [name, expression]),
);

function decode(expression) {
  let at = 0;
  const value = () => {
    const rest = expression.slice(at);
    const literal = /^(?:"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|null|!0|!1)/.exec(rest)?.[0];
    if (literal) {
      at += literal.length;
      return literal === "!0" ? true : literal === "!1" ? false : JSON.parse(literal);
    }
    const list = /^A\.a\(s\(\[/.exec(rest)?.[0];
    if (list) {
      at += list.length;
      return items("]");
    }
    const node = /^new A\.([\w$]+)\(/.exec(rest);
    if (node) {
      const render = NODES[node[1]];
      if (!render) throw new Error(`Unknown AST class A.${node[1]}; update NODES`);
      at += node[0].length;
      return render(items(")"));
    }
    const reference = /^B\.([\w$]+)/.exec(rest);
    if (!reference || !constants.has(reference[1]))
      throw new Error(`Cannot decode: ${rest.slice(0, 80)}`);
    at += reference[0].length;
    return decode(constants.get(reference[1]));
  };
  const items = (close) => {
    const out = [];
    while (expression[at] !== close) {
      out.push(value());
      if (expression[at] === ",") at++;
    }
    at++;
    return out;
  };
  return value();
}

const documents = [...constants.values()].filter((e) => e.startsWith("new A.cB(")).map(decode);
if (!documents.some((d) => d.startsWith("mutation CreateReservation(")))
  throw new Error("CreateReservation not found; the bundle's class names changed, update NODES");
console.log(documents.sort().join("\n\n# ---\n\n"));
