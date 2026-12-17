import { readFileSync } from "node:fs";
import { extname } from "node:path";

import { type ManifestEntry, type ManifestFiles } from "../../src/lib/manifest-shard";

/** site/build/manifest.json: every path served from R2. Nothing in it depends on when or where it was built. */
export interface Manifest {
  files: ManifestFiles;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json",
  ".jsonld": "application/ld+json",
  ".nt": "application/n-triples",
  ".ttl": "text/turtle; charset=utf-8",
};

// The official originals. Other sites' HTML is shown as text, not rendered as a page of legalgraph.org.
const SOURCE_TYPES: Record<string, string> = {
  ".html": "text/plain; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".pdf": "application/pdf",
  ".xml": "application/xml; charset=utf-8",
  ".yaml": "text/plain; charset=utf-8",
};

export function contentTypeOf(path: string): string {
  const types = path.startsWith("sources/") ? SOURCE_TYPES : TYPES;
  const type = types[extname(path)];
  if (!type) {
    throw new Error(`${path}: no content type for this kind of file; add it to scripts/r2/manifest.ts`);
  }
  return type;
}

/** One line per file, sorted, so two manifests can be compared with diff. */
export function formatManifest(files: ManifestFiles): string {
  const lines = Object.keys(files)
    .sort()
    .map((path) => `${JSON.stringify(path)}: ${JSON.stringify(files[path])}`);
  return `{"files": {\n${lines.join(",\n")}\n}}\n`;
}

export function parseManifest(text: string): Manifest {
  const manifest = JSON.parse(text) as Manifest;
  if (typeof manifest?.files !== "object" || manifest.files === null) {
    throw new Error("not a build manifest");
  }
  return manifest;
}

export function readManifest(file: string): Manifest {
  return parseManifest(readFileSync(file, "utf8"));
}

/** Each content once, with one of the paths that have it. */
export function distinctBlobs(manifest: Manifest): Map<string, { path: string; entry: ManifestEntry }> {
  const blobs = new Map<string, { path: string; entry: ManifestEntry }>();
  for (const [path, entry] of Object.entries(manifest.files)) {
    if (!blobs.has(entry[0])) blobs.set(entry[0], { path, entry });
  }
  return blobs;
}
