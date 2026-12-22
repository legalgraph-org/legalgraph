// Checks of the real build, as `make site` leaves it. CI runs them on exactly what it deploys; without a
// build (a contributor who only changed a component) they are skipped, and CI must never skip them.
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { listFiles } from "../../scripts/r2/files";
import { readManifest, type Manifest } from "../../scripts/r2/manifest";
import { limitProblems } from "../../scripts/r2/package";
import { checksFor, checksForKeyUrl, runChecks } from "../../scripts/r2/parity";
import { isInR2, shardFile } from "../../src/lib/manifest-shard";
import { startWorker } from "./server";

const built = existsSync("build/manifest.json");
if (!built && !process.env.CI) {
  console.warn("No build in site/build: the checks of the built site are skipped. `make site` makes one.");
}

describe.skipIf(!built && !process.env.CI)("the built site", () => {
  let manifest: Manifest;
  let paths: string[];
  beforeAll(() => {
    manifest = readManifest("build/manifest.json");
    paths = Object.keys(manifest.files);
  });

  it("has every file once: in dist or in the manifest", () => {
    expect(listFiles("dist").filter((file) => isInR2(file.path))).toEqual([]);
    expect(listFiles("dist-r2").map((file) => file.path)).toEqual([...paths].sort());
  });

  it("is within the limits", () => {
    expect(limitProblems(listFiles("dist"), listFiles("dist-r2"))).toEqual([]);
  });

  it("has 256 shards that hold the whole manifest", () => {
    const shards = new Map<string, Record<string, unknown>>();
    for (const { path } of listFiles("dist/_m"))
      shards.set(`_m/${path}`, JSON.parse(readFileSync(`dist/_m/${path}`, "utf8")));
    expect(shards.size).toBe(256);
    expect(
      paths.filter(
        (path) => JSON.stringify(shards.get(shardFile(path))?.[path]) !== JSON.stringify(manifest.files[path]),
      ),
    ).toEqual([]);
    expect([...shards.values()].reduce((sum, shard) => sum + Object.keys(shard).length, 0)).toBe(paths.length);
  });

  describe("behind the Worker", () => {
    let worker: Awaited<ReturnType<typeof startWorker>>;
    beforeAll(async () => {
      worker = await startWorker(join(process.cwd(), "dist"));
    }, 60_000);
    afterAll(() => worker?.close());

    it("returns the key addresses and a sample of each kind of file as built", async () => {
      const kinds = Map.groupBy(paths, (path) => `${path.slice(0, path.indexOf("/"))} ${extname(path)}`);
      const chosen = [...kinds.values()].flatMap((kind) =>
        kind.filter((_, i) => i % Math.ceil(kind.length / 10) === 0),
      );
      const key = readFileSync("scripts/key-urls.txt", "utf8")
        .split("\n")
        .filter((line) => line !== "" && !line.startsWith("#"))
        .flatMap((line) => checksForKeyUrl(line, manifest));
      const checks = [...key, ...chosen.flatMap((path) => checksFor(path, manifest.files[path]))];
      const wanted = new Set(checks.map((check) => check.sha256));
      await worker.seed(
        manifest.files,
        "dist-r2",
        paths.filter((path) => wanted.has(manifest.files[path][0])),
      );
      expect(await runChecks(worker.url.href, checks, { retries: 0 })).toEqual([]);
    }, 60_000);
  });
});
