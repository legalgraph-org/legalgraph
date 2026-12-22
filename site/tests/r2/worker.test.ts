import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { sha256 } from "../../scripts/r2/files";
import { buildManifest, split, writeShards } from "../../scripts/r2/package";
import { R2_FOLDERS } from "../../src/lib/manifest-shard";
import { isNotModified, parseRange } from "../../worker/conditions";
import { parseJsonc, SITE, writeSite } from "./fixture";
import { startWorker } from "./server";

let worker: Awaited<ReturnType<typeof startWorker>>;
const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  worker.get(path, { headers, method });
const BROWSER = { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" };

beforeAll(async () => {
  const root = writeSite();
  split(join(root, "dist"), join(root, "dist-r2"));
  const files = await buildManifest(join(root, "dist-r2"));
  writeShards(files, join(root, "dist"));
  worker = await startWorker(join(root, "dist"));
  await worker.seed(
    files,
    join(root, "dist-r2"),
    Object.keys(files).filter((path) => path !== "id/LOST.html"),
  );
}, 60_000);
afterAll(() => worker?.close());

describe("content negotiation", () => {
  it.each(["text/turtle", "application/n-triples", "application/rdf+xml", "application/ld+json"])(
    "gives Turtle to a client that asks for %s",
    async (accept) => {
      const response = await get("/id/DE-DDG", { Accept: accept });
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("text/turtle; charset=utf-8");
      expect(response.headers.get("Vary")).toBe("Accept");
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(await response.text()).toBe(SITE["id/DE-DDG.ttl"]);
    },
  );

  it("gives the page to a browser, with a link to the Turtle", async () => {
    const response = await get("/id/DE-DDG", BROWSER);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("Vary")).toBe("Accept");
    expect(response.headers.get("Link")).toBe('</id/DE-DDG.ttl>; rel="alternate"; type="text/turtle"');
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await response.text()).toBe(SITE["id/DE-DDG.html"]);
  });

  it("gives the Turtle file itself whatever is asked for", async () => {
    expect(await (await get("/vocab/Email.ttl", BROWSER)).text()).toBe(SITE["vocab/Email.ttl"]);
    expect((await get("/vocab/Terms", BROWSER)).status).toBe(404);
  });
});

describe("addresses", () => {
  it.each([
    ["/id/DE-DDG.html?x=1", "/id/DE-DDG?x=1"],
    ["/id/DE-DDG/", "/id/DE-DDG"],
    ["/id/DE-B%c3%84O-s2a", "/id/DE-B%C3%84O-s2a"],
    ["/sources/de/ddg/notes.html", "/sources/de/ddg/notes"],
  ])("redirect %s to %s, as static assets do", async (path, location) => {
    const response = await get(path);
    expect([response.status, response.headers.get("Location")]).toEqual([307, location]);
  });

  it("may have letters outside ASCII", async () => {
    expect(await (await get("/id/DE-B%C3%84O-s2a")).text()).toBe(SITE["id/DE-BÄO-s2a.html"]);
  });

  it.each(["/id/NOPE", "/id/NOPE.ttl", "/sources/nope.xml", "/graph-node/DE-DDG", "/id/constructor", "/nope"])(
    "that do not exist give the 404 page: %s",
    async (path) => {
      const response = await get(path, BROWSER);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(SITE["404.html"]);
    },
  );

  it("outside the graph are static assets", async () => {
    expect(await (await get("/en")).text()).toBe(SITE["en.html"]);
    expect((await get("/sources/")).headers.get("Location")).toBe("/sources");
    expect((await get("/sources")).headers.get("Location")).toBe("/en/sources");
  });
});

describe("responses", () => {
  it.each([
    ["/sources/de/ddg/source.yaml", "text/plain; charset=utf-8"],
    ["/sources/de/ddg/ddg.xml", "application/xml; charset=utf-8"],
    ["/sources/de/ddg/notes", "text/plain; charset=utf-8"],
    ["/sources/fr/lcen/lcen.pdf", "application/pdf"],
    ["/graph-node/DE-DDG.json", "application/json"],
    ["/graph-text/DE-DDG.json", "application/json"],
    ["/downloads/legalgraph.nt", "application/n-triples"],
    ["/downloads/legalgraph.jsonld", "application/ld+json"],
  ])("%s is %s", async (path, type) => {
    const response = await get(path);
    expect([response.status, response.headers.get("Content-Type")]).toEqual([200, type]);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=3600");
    expect(response.headers.get("X-Build-Id")).toBe("local");
    expect(response.headers.get("X-Content-Sha256")).toBe(response.headers.get("ETag")!.replaceAll('"', ""));
  });

  it("come from the cache the second time, unchanged", async () => {
    const [first, second] = [await get("/id/DE-DDG"), await get("/id/DE-DDG")];
    expect(await second.text()).toBe(await first.text());
    expect([...second.headers.keys()].sort()).toEqual([...first.headers.keys()].sort());
  });

  it("say 503 when a file of the manifest is not in R2", async () => {
    const response = await get("/id/LOST");
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("to HEAD have the size and no body", async () => {
    const response = await get("/sources/fr/lcen/lcen.pdf", {}, "HEAD");
    expect([response.status, response.headers.get("Content-Length")]).toEqual([200, "15"]);
    expect(await response.text()).toBe("");
  });

  it("are 304 for content the client has", async () => {
    const etag = `"${sha256(SITE["id/DE-DDG.html"])}"`;
    expect((await get("/id/DE-DDG")).headers.get("ETag")).toBe(etag);
    expect((await get("/id/DE-DDG", { "If-None-Match": etag })).status).toBe(304);
    expect((await get("/id/DE-DDG", { "If-None-Match": '"other"' })).status).toBe(200);
  });

  it("can be a part of a file", async () => {
    const part = await get("/sources/fr/lcen/lcen.pdf", { Range: "bytes=5-7" });
    expect([part.status, part.headers.get("Content-Range"), await part.text()]).toEqual([206, "bytes 5-7/15", "012"]);
    const beyond = await get("/sources/fr/lcen/lcen.pdf", { Range: "bytes=99-" });
    expect([beyond.status, beyond.headers.get("Content-Range")]).toEqual([416, "bytes */15"]);
  });

  it("refuse other methods", async () => {
    const response = await get("/id/DE-DDG", {}, "POST");
    expect([response.status, response.headers.get("Allow")]).toEqual([405, "GET, HEAD"]);
  });
});

describe("wrangler.jsonc", () => {
  it("sends every folder in R2 to the Worker, and nothing else", () => {
    const config = parseJsonc(readFileSync("wrangler.jsonc", "utf8"));
    expect(new Set<string>(config.assets.run_worker_first)).toEqual(
      new Set(R2_FOLDERS.map((folder) => `/${folder}/*`)),
    );
  });
});

describe("conditional requests", () => {
  const range = (value: string, more: Record<string, string> = {}) =>
    parseRange(new Headers({ Range: value, ...more }), 10, '"a"');

  it("read one byte range", () => {
    expect(range("bytes=2-4")).toEqual({ offset: 2, length: 3 });
    expect(range("bytes=2-")).toEqual({ offset: 2, length: 8 });
    expect(range("bytes=-3")).toEqual({ offset: 7, length: 3 });
    expect(range("bytes=-30")).toEqual({ offset: 0, length: 10 });
    expect(range("bytes=8-99")).toEqual({ offset: 8, length: 2 });
    expect([range("bytes=10-"), range("bytes=-0")]).toEqual(["unsatisfiable", "unsatisfiable"]);
  });

  it("fall back to the whole content", () => {
    expect([range("bytes=1-2,4-5"), range("bytes=4-2"), range("bytes=-"), range("lines=1-2")]).toEqual(
      Array(4).fill(undefined),
    );
    expect(range("bytes=2-4", { "If-Range": '"b"' })).toBeUndefined();
    expect(range("bytes=2-4", { "If-Range": '"a"' })).toEqual({ offset: 2, length: 3 });
  });

  it("compare ETags weakly, in lists too", () => {
    const matches = (value: string) => isNotModified(new Headers({ "If-None-Match": value }), '"a"');
    expect([matches('"a"'), matches('W/"a"'), matches('"b", W/"a"'), matches("*"), matches('"b"')]).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
  });
});
