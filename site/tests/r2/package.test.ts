import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "bun:test";

import { listFiles, sha256 } from "../../scripts/r2/files";
import { contentTypeOf, formatManifest, parseManifest } from "../../scripts/r2/manifest";
import { buildManifest, LIMITS, limitProblems, split, writeShards } from "../../scripts/r2/package";
import { isInR2, shardFile, shardOf } from "../../src/lib/manifest-shard";
import { SITE, writeSite } from "./fixture";

describe("packaging a build", () => {
  it("puts every file either in dist or in the manifest", async () => {
    const root = writeSite();
    split(join(root, "dist"), join(root, "dist-r2"));
    const files = await buildManifest(join(root, "dist-r2"));
    const assets = listFiles(join(root, "dist")).map((file) => file.path);
    expect([...assets, ...Object.keys(files)].sort()).toEqual(Object.keys(SITE).sort());
    expect(assets.some(isInR2)).toBe(false);
    const turtle = SITE["id/DE-BÄO-s2a.ttl"];
    expect(files["id/DE-BÄO-s2a.ttl"]).toEqual([
      sha256(turtle),
      Buffer.byteLength(turtle),
      "text/turtle; charset=utf-8",
    ]);
  });

  it("refuses a build that is already split", () => {
    const root = writeSite({ "en.html": "x" });
    expect(() => split(join(root, "dist"), join(root, "dist-r2"))).toThrow("build the site first");
    expect(existsSync(join(root, "dist", "en.html"))).toBe(true);
  });

  it("writes 256 shards, with each path in its own", async () => {
    const root = writeSite();
    split(join(root, "dist"), join(root, "dist-r2"));
    const files = await buildManifest(join(root, "dist-r2"));
    writeShards(files, join(root, "dist"));
    expect(readdirSync(join(root, "dist", "_m"))).toHaveLength(256);
    for (const [path, entry] of Object.entries(files)) {
      expect(JSON.parse(readFileSync(join(root, "dist", shardFile(path)), "utf8"))[path]).toEqual(entry);
    }
  });

  it("hashes paths with 32-bit FNV-1a", () => {
    // Reference values of FNV-1a 32: "" 811c9dc5, "a" e40c292c, "foobar" bf9cf968.
    expect([shardOf(""), shardOf("a"), shardOf("foobar")]).toEqual(["c5", "2c", "68"]);
  });

  it("gives the same manifest whatever order the files were found in", () => {
    const a = formatManifest({ "id/B.ttl": ["1", 1, "x"], "id/A.ttl": ["2", 2, "y"] });
    const b = formatManifest({ "id/A.ttl": ["2", 2, "y"], "id/B.ttl": ["1", 1, "x"] });
    expect(a).toBe(b);
    expect(Object.keys(parseManifest(a).files)).toEqual(["id/A.ttl", "id/B.ttl"]);
  });
});

describe("content types", () => {
  it.each([
    ["id/DE-DDG.html", "text/html; charset=utf-8"],
    ["id/DE-DDG.ttl", "text/turtle; charset=utf-8"],
    ["sources/de/ddg/ddg.xml", "application/xml; charset=utf-8"],
    ["sources/de/ddg/source.yaml", "text/plain; charset=utf-8"],
    ["sources/ie/x/ie-7.html", "text/plain; charset=utf-8"],
    ["sources/fr/x/x.pdf", "application/pdf"],
    ["graph-node/DE-DDG.json", "application/json"],
    ["downloads/legalgraph.nt", "application/n-triples"],
    ["downloads/legalgraph.jsonld", "application/ld+json"],
  ])("%s is %s", (path, type) => {
    expect(contentTypeOf(path)).toBe(type);
  });

  it("are required for every file", () => {
    expect(() => contentTypeOf("sources/de/ddg/scan.tiff")).toThrow("no content type");
    expect(() => contentTypeOf("id/README")).toThrow("no content type");
  });
});

describe("limits", () => {
  const many = (count: number, folder: string) =>
    Array.from({ length: count }, (_, i) => ({ path: `${folder}/${i}.html`, size: 1 }));

  it("name the folders that have too many files", () => {
    expect(limitProblems(many(LIMITS.assetFiles, "en"), [])).toEqual([]);
    const [problem] = limitProblems([...many(LIMITS.assetFiles, "tags"), ...many(3, "en")], []);
    expect(problem).toContain("2003 files");
    expect(problem).toContain("tags/ 2000, en/ 3");
  });

  it("apply to the size of assets, of the graph index and of files for R2", () => {
    expect(limitProblems([{ path: "big.js", size: LIMITS.assetBytes + 1 }], [])[0]).toContain("dist/big.js");
    expect(limitProblems([{ path: "graph-index.json", size: LIMITS.graphIndexBytes + 1 }], [])[0]).toContain("split");
    expect(limitProblems([], [{ path: "downloads/x.nt", size: LIMITS.blobBytes + 1 }])[0]).toContain("multipart");
  });
});
