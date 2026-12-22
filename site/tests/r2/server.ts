import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { blobKey, type ManifestFiles } from "../../src/lib/manifest-shard";

/**
 * The Worker as configured in wrangler.jsonc, in front of the given static assets, with an empty local R2.
 * It runs under Node in a child process (worker-host.mjs): Wrangler's harness cannot serve requests under
 * Bun. Requests go to it over HTTP.
 */
export async function startWorker(dist: string) {
  const host = spawn("node", [join(import.meta.dirname, "worker-host.mjs"), dist], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const next = async (): Promise<Record<string, unknown>> => {
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error("the Worker host exited");
      if (value.startsWith("worker-host ")) return JSON.parse(value.slice("worker-host ".length));
    }
  };
  const url = new URL(String((await next()).url));
  return {
    url,
    get: (path: string, init: RequestInit = {}) => fetch(new URL(path, url), { redirect: "manual", ...init }),
    async seed(files: ManifestFiles, distR2: string, paths: string[]) {
      const seed = paths.map((path) => [blobKey(files[path][0]), join(distR2, path)]);
      host.stdin.write(`${JSON.stringify({ seed })}\n`);
      await next();
    },
    close() {
      host.stdin.end();
      host.kill();
    },
  };
}
