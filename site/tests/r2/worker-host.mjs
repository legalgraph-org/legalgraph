// Runs the Worker for the tests under Node: `node tests/r2/worker-host.mjs <dist>`.
// Wrangler's test harness cannot serve requests under Bun (oven-sh/bun#39247), so `bun test` starts
// it here, in a child process, and talks to it over HTTP. Protocol on stdio, one JSON line each; the
// lines it writes start with "worker-host ", since Wrangler logs to stdout too:
//   out: {"url": "http://127.0.0.1:…/"}              once the Worker listens
//   in:  {"seed": [["blobs/<sha256>", "<file>"], …]}  put the files into the local R2 bucket
//   out: {"seeded": <count>}
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

import ts from "typescript";
import { createTestHarness } from "wrangler";

const config = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc", "utf8")).config;
config.main = resolve(config.main);
config.assets.directory = resolve(process.argv[2]);

const server = createTestHarness({ workers: [{ config }] });
const { url } = await server.listen();
const { DATA } = await server.getWorker().getEnv();
const send = (message) => process.stdout.write(`worker-host ${JSON.stringify(message)}\n`);
send({ url: url.href });

for await (const line of createInterface({ input: process.stdin })) {
  const { seed } = JSON.parse(line);
  for (const [key, file] of seed) await DATA.put(key, readFileSync(file));
  send({ seeded: seed.length });
}
await server.close();
