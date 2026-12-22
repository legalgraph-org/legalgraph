import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "bun:test";

import { describeError } from "../../scripts/r2/cli";
import {
  DEPLOYED_LOG,
  getManifest,
  manifestKey,
  NO_COMMIT,
  putManifest,
  readDeploys,
  recordDeploy,
} from "../../scripts/r2/deploys";
import { diffManifests, formatDiff, isMassRemoval } from "../../scripts/r2/diff";
import { sha256 } from "../../scripts/r2/files";
import { deleteBlobs, planGc } from "../../scripts/r2/gc";
import { distinctBlobs, formatManifest, type Manifest } from "../../scripts/r2/manifest";
import { buildManifest, split } from "../../scripts/r2/package";
import { accessHeaders, checksFor, checksForKeyUrl, runChecks, sample } from "../../scripts/r2/parity";
import { configuredBucket, r2Store } from "../../scripts/r2/store";
import { missingBlobs, uploadBlobs } from "../../scripts/r2/upload";
import { blobKey } from "../../src/lib/manifest-shard";
import { MemoryStore, parseJsonc, SITE, writeSite } from "./fixture";

const commit = (n: number) => n.toString(16).padStart(40, "0");
const quiet = { log: () => {} };
const daysAgo = (store: MemoryStore, days: number) => new Date(store.now.getTime() - days * 86_400_000);

let store: MemoryStore;
beforeEach(() => {
  store = new MemoryStore();
});

describe("r2-upload", () => {
  let distR2: string;
  let manifest: Manifest;
  beforeEach(async () => {
    const root = writeSite({ ...SITE, "id/COPY.ttl": SITE["id/DE-DDG.ttl"] });
    distR2 = join(root, "dist-r2");
    split(join(root, "dist"), distR2);
    manifest = { files: await buildManifest(distR2) };
  });

  it("stores each content once, under its hash, with its type", async () => {
    const uploaded = await uploadBlobs(manifest, distR2, store, quiet);
    expect(uploaded).toBe(Object.keys(manifest.files).length - 1);
    expect(store.objects.get(blobKey(sha256(SITE["id/DE-DDG.ttl"])))).toMatchObject({
      text: SITE["id/DE-DDG.ttl"],
      type: "text/turtle; charset=utf-8",
    });
  });

  it("leaves what is there alone", async () => {
    const key = blobKey(sha256(SITE["id/DE-DDG.html"]));
    await store.create(key, "already here", "text/plain");
    await uploadBlobs(manifest, distR2, store, quiet);
    expect(store.objects.get(key)!.text).toBe("already here");
    expect(await uploadBlobs(manifest, distR2, store, quiet)).toBe(0);
  });

  it("finds what the bucket lacks with one listing, not a request per file", async () => {
    const present = sha256(SITE["id/DE-DDG.html"]);
    await store.create(blobKey(present), SITE["id/DE-DDG.html"], "text/html");
    await store.create(`manifests/${present}`, "not a blob", "text/plain");
    let asked = 0;
    const counting = Object.assign(Object.create(store), { exists: async () => (asked++, false) }) as typeof store;
    const missing = await missingBlobs(manifest, counting);
    expect(asked).toBe(0);
    expect(missing.map(([hash]) => hash)).not.toContain(present);
    expect(missing).toHaveLength(distinctBlobs(manifest).size - 1);
  });

  it("refuses a file that does not match the manifest", async () => {
    writeFileSync(join(distR2, "id/DE-DDG.html"), "tampered");
    await expect(uploadBlobs(manifest, distR2, store, quiet)).rejects.toThrow("id/DE-DDG.html does not match");
    expect([...store.objects.values()].some((object) => object.text === "tampered")).toBe(false);
  });

  it("uploads nothing in a dry run or over the budget, unless told to", async () => {
    await uploadBlobs(manifest, distR2, store, { ...quiet, dryRun: true });
    await expect(uploadBlobs(manifest, distR2, store, { ...quiet, budget: 3 })).rejects.toThrow("--full");
    expect(store.objects.size).toBe(0);
    expect(await uploadBlobs(manifest, distR2, store, { ...quiet, budget: 3, full: true })).toBeGreaterThan(3);
  });
});

describe("the record of deploys", () => {
  it("adds a line per deploy", async () => {
    await recordDeploy(store, { time: "t1", commit: commit(1), version: "v1" });
    await recordDeploy(store, { time: "t2", commit: commit(2), version: "v2" });
    expect(await readDeploys(store)).toEqual([
      { time: "t1", commit: commit(1), version: "v1" },
      { time: "t2", commit: commit(2), version: "v2" },
    ]);
    await expect(recordDeploy(store, { time: "t", commit: "main", version: "v" })).rejects.toThrow("full commit SHA");
  });

  it("keeps the first manifest of a commit", async () => {
    const first = formatManifest({ "id/A.ttl": ["1", 1, "x"] });
    await putManifest(store, first, commit(1));
    await putManifest(store, first, commit(1));
    await expect(putManifest(store, formatManifest({}), commit(1))).rejects.toThrow("not reproducible");
    expect((await getManifest(store, commit(1))).text).toBe(first);
  });
});

describe("r2-gc", () => {
  async function deployed(n: number, blob: string, uploadedDaysAgo: number) {
    const now = store.now;
    store.now = daysAgo(store, uploadedDaysAgo);
    await store.create(blobKey(blob), blob, "text/plain");
    store.now = now;
    await putManifest(store, formatManifest({ [`id/${n}.ttl`]: [blob, blob.length, "x"] }), commit(n));
    await recordDeploy(store, { time: `t${n}`, commit: commit(n), version: `v${n}` });
  }

  it("keeps the blobs of the last 20 deploys and of the last 30 days", async () => {
    for (let n = 1; n <= 22; n++) await deployed(n, `blob${n}`, 100);
    store.now = daysAgo(store, 29);
    await store.create(blobKey("recent"), "recent", "text/plain");
    store.now = new Date("2026-12-17T12:00:00Z");

    const plan = await planGc(store, store.now);
    expect(plan.deletable.map((object) => object.key).sort()).toEqual([blobKey("blob1"), blobKey("blob2")]);
    expect(plan.kept.count).toBe(21);
    expect(store.objects.has(blobKey("blob1"))).toBe(true);

    await deleteBlobs(store, plan);
    expect(store.objects.has(blobKey("blob1"))).toBe(false);
    expect(store.objects.has(blobKey("blob3"))).toBe(true);
    expect(store.objects.has(manifestKey(commit(1)))).toBe(true);
    expect(store.objects.has(DEPLOYED_LOG)).toBe(true);
  });

  it("keeps an old build that was rolled back to", async () => {
    for (let n = 1; n <= 25; n++) await deployed(n, `blob${n}`, 100);
    await recordDeploy(store, { time: "t", commit: commit(1), version: "v1" });
    await recordDeploy(store, { time: "t", commit: NO_COMMIT, version: "from-before-r2" });
    const keys = (await planGc(store, store.now)).deletable.map((object) => object.key);
    expect(keys).not.toContain(blobKey("blob1"));
    expect(keys).toContain(blobKey("blob2"));
  });

  it("plans nothing when it cannot tell what is in use", async () => {
    await store.create(blobKey("x"), "x", "text/plain");
    await expect(planGc(store, store.now)).rejects.toThrow("no deploy is recorded");
    await deployed(1, "blob1", 100);
    await store.remove(manifestKey(commit(1)));
    await expect(planGc(store, store.now)).rejects.toThrow("not in the bucket");
  });
});

describe("manifest-diff", () => {
  const manifest = (paths: string[], hash = "1"): Manifest => ({
    files: Object.fromEntries(paths.map((path) => [path, [hash, 1, "x"]])),
  });

  it("finds added, changed and removed files", () => {
    const next = manifest(["id/A.ttl", "id/C.ttl"]);
    next.files["id/A.ttl"] = ["2", 1, "x"];
    expect(diffManifests(manifest(["id/A.ttl", "id/B.ttl"]), next)).toEqual({
      previous: 2,
      added: ["id/C.ttl"],
      removed: ["id/B.ttl"],
      changed: ["id/A.ttl"],
    });
  });

  it("lists removed identifiers first", () => {
    const old = manifest(["downloads/x.json", "id/B.ttl"]);
    const report = formatDiff(diffManifests(old, manifest(["graph-node/N.json"])), "site-1");
    const order = ["/id/B.ttl", "/downloads/x.json", "/graph-node/N.json"].map((path) => report.indexOf(path));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("calls more than 5% removed a mass removal", () => {
    const paths = Array.from({ length: 100 }, (_, i) => `id/${i}.ttl`);
    expect(isMassRemoval(diffManifests(manifest(paths), manifest(paths.slice(5))))).toBe(false);
    expect(isMassRemoval(diffManifests(manifest(paths), manifest(paths.slice(6))))).toBe(true);
    expect(isMassRemoval(diffManifests(manifest([]), manifest(paths)))).toBe(false);
  });
});

describe("url-parity", () => {
  const page = "<h1>A</h1>";
  const manifest: Manifest = {
    files: {
      "id/BÄ.html": [sha256(page), page.length, "text/html; charset=utf-8"],
      "id/BÄ.ttl": [sha256("turtle"), 6, "text/turtle; charset=utf-8"],
    },
  };
  const answer = (status: number, type: string, body: string) =>
    (async () => new Response(body, { status, headers: { "Content-Type": type } })) as unknown as typeof fetch;

  it("asks for pages without .html and for Turtle both ways", () => {
    expect(checksFor("id/BÄ.html", manifest.files["id/BÄ.html"]).map((c) => c.path)).toEqual(["/id/B%C3%84"]);
    const turtle = checksFor("id/BÄ.ttl", manifest.files["id/BÄ.ttl"]);
    expect(turtle.map((c) => [c.path, c.accept.split(",")[0]])).toEqual([
      ["/id/B%C3%84.ttl", "text/html"],
      ["/id/B%C3%84", "text/turtle"],
    ]);
    expect(checksForKeyUrl("200 /id/B%C3%84", manifest)).toHaveLength(3);
    expect(checksForKeyUrl("404 /nope", manifest)).toEqual([expect.objectContaining({ path: "/nope", status: 404 })]);
  });

  it("finds a wrong status, type or content", async () => {
    const checks = checksFor("id/BÄ.html", manifest.files["id/BÄ.html"]);
    const problem = async (get: typeof fetch) =>
      (await runChecks("https://x", checks, { get, retries: 0 })).map((mismatch) => mismatch.problem).join();
    expect(await problem(answer(200, "text/html; charset=utf-8", page))).toBe("");
    expect(await problem(answer(404, "text/html; charset=utf-8", page))).toContain("status 404");
    expect(await problem(answer(200, "text/plain", page))).toContain("type text/plain");
    expect(await problem(answer(200, "text/html; charset=utf-8", "other"))).toContain("other content");
  });

  it("checks bytes on a candidate, and on legalgraph.org which file the Worker served", async () => {
    const entry = manifest.files["id/BÄ.html"];
    const checks = checksFor("id/BÄ.html", entry);
    const run = async (content: "bytes" | "identity", body: string, served?: string) => {
      const headers: Record<string, string> = {
        "Content-Type": entry[2],
        ...(served ? { "X-Content-Sha256": served } : {}),
      };
      const get = (async () => new Response(body, { headers })) as unknown as typeof fetch;
      const changed: number[] = [];
      const problems = await runChecks("https://x", checks, {
        get,
        retries: 0,
        content,
        onChanged: (_, size) => changed.push(size),
      });
      return { problems: problems.map((m) => m.problem).join(), changed };
    };
    const changedBody = `<script>beacon</script>${page}`;
    expect(await run("bytes", page)).toEqual({ problems: "", changed: [] });
    expect((await run("bytes", changedBody, entry[0])).problems).toMatch(
      /^other content than in the build \(\d+ bytes\)$/,
    );
    expect(await run("identity", page, entry[0])).toEqual({ problems: "", changed: [] });
    expect(await run("identity", changedBody, entry[0])).toEqual({ problems: "", changed: [changedBody.length] });
    expect((await run("identity", page)).problems).toBe("no X-Content-Sha256");
    expect((await run("identity", page, "f".repeat(64))).problems).toBe("another file than in the build");
  });

  it("repeats failed checks before reporting them", async () => {
    let calls = 0;
    const get = (async () => new Response("", { status: calls++ === 0 ? 500 : 404 })) as unknown as typeof fetch;
    const checks = checksForKeyUrl("404 /nope", manifest);
    expect(await runChecks("https://x", checks, { get, retries: 1, retryDelayMs: 0 })).toEqual([]);
  });

  it("passes Cloudflare Access with the service token, when there is one", () => {
    expect(accessHeaders({})).toEqual({});
    expect(accessHeaders({ CF_ACCESS_CLIENT_ID: "id", CF_ACCESS_CLIENT_SECRET: "secret" })).toEqual({
      "CF-Access-Client-Id": "id",
      "CF-Access-Client-Secret": "secret",
    });
  });

  it("samples without repeating", () => {
    expect(sample([1, 2, 3], 5).sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect(new Set(sample([1, 2, 3, 4], 2)).size).toBe(2);
  });
});

describe("the R2 client", () => {
  // Just enough of S3: conditional PUT, GET, HEAD, DELETE on one bucket.
  it("creates without overwriting, and tells a missing object from an error", async () => {
    const objects = new Map<string, string>();
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const key = request.url!.split("?")[0];
        const found = objects.get(key);
        const etag = `"${sha256(found ?? "")}"`;
        const { "if-none-match": ifNone, "if-match": ifMatch } = request.headers;
        if (key.endsWith("/forbidden")) return response.writeHead(403).end();
        if (request.method === "PUT") {
          if ((ifNone === "*" && found !== undefined) || (ifMatch && ifMatch !== etag))
            return response.writeHead(412).end();
          objects.set(key, Buffer.concat(chunks).toString());
          return response.writeHead(200).end();
        }
        if (found === undefined) return response.writeHead(404).end();
        return response.writeHead(200, { ETag: etag }).end(request.method === "HEAD" ? undefined : found);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const env = { CLOUDFLARE_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", R2_BUCKET: "bucket" };
      const r2 = r2Store(env, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      expect(await r2.exists("blobs/1")).toBe(false);
      expect(await r2.read("blobs/1")).toBeUndefined();
      expect(await r2.create("blobs/1", "one", "text/plain")).toBe(true);
      expect(await r2.create("blobs/1", "two", "text/plain")).toBe(false);
      const read = await r2.read("blobs/1");
      expect(read?.text).toBe("one");
      await r2.replace("blobs/1", "three", "text/plain", read!.version);
      await expect(r2.replace("blobs/1", "four", "text/plain", read!.version)).rejects.toThrow();
      expect((await r2.read("blobs/1"))?.text).toBe("three");
      await expect(r2.exists("forbidden")).rejects.toThrow();
    } finally {
      server.close();
    }
  });

  it("says what a refused request means, not just UnknownError", () => {
    const refused = Object.assign(new Error("UnknownError"), { name: "Unknown", $metadata: { httpStatusCode: 401 } });
    expect(describeError(refused)).toMatch(/^HTTP 401, R2 does not know these credentials: check R2_ACCESS_KEY_ID/);
    expect(describeError(new Error("set R2_ACCESS_KEY_ID"))).toBe("set R2_ACCESS_KEY_ID");
  });

  it("uses the bucket the Worker reads from", () => {
    expect(configuredBucket("wrangler.jsonc")).toBe(
      parseJsonc(readFileSync("wrangler.jsonc", "utf8")).r2_buckets[0].bucket_name,
    );
  });

  it("names missing variables, never their values", () => {
    expect(() => r2Store({ R2_BUCKET: "secret-name" })).toThrow(
      /^set CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY$/,
    );
  });
});
