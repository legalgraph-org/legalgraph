import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { createTestHarness } from "wrangler";

import { blobKey, type ManifestFiles } from "../../src/lib/manifest-shard";
import { parseJsonc } from "./fixture";

interface Bucket {
  put(key: string, value: string | Uint8Array): Promise<unknown>;
}

/** The Worker as configured in wrangler.jsonc, in front of the given static assets, with an empty local R2. */
export async function startWorker(dist: string) {
  const config = parseJsonc(readFileSync("wrangler.jsonc", "utf8"));
  config.main = resolve(config.main);
  config.assets.directory = dist;
  const server = createTestHarness({ workers: [{ config }] });
  await server.listen();
  const { DATA } = (await server.getWorker().getEnv()) as { DATA: Bucket };
  return {
    server,
    get: (path: string, init: RequestInit = {}) =>
      server.fetch(path, { redirect: "manual", ...init } as never) as unknown as Promise<Response>,
    async seed(files: ManifestFiles, distR2: string, paths: string[]) {
      for (const path of paths) await DATA.put(blobKey(files[path]![0]), readFileSync(join(distR2, path)));
    },
  };
}
