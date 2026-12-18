// Where a file of the graph is found in a build's manifest. The build (scripts/package-build.ts) and the
// Worker (worker/index.ts) both import this module, so they cannot disagree.
//
// The manifest maps each path served from R2 to its content: `id/DE-DDG.html` → its SHA-256, size and
// content type. It is split into 256 files by a hash of the path, /_m/00.json … /_m/ff.json, which are
// static assets of the Worker version: however large the graph gets, a version has 256 of them.

/** The folders whose files are stored in R2. Everything else in the build is a static asset. */
export const R2_FOLDERS = ["id", "vocab", "graph-node", "graph-text", "sources", "downloads"] as const;

export const SHARD_COUNT = 256;
export const SHARD_FOLDER = "_m";

/** One file: its SHA-256 (the R2 key is blobs/<sha256>), its size in bytes, its Content-Type. */
export type ManifestEntry = [sha256: string, size: number, contentType: string];

/** Paths without a leading slash, not percent-encoded, as in the build's folders. */
export type ManifestFiles = Record<string, ManifestEntry>;

/** The shard of a path: 32-bit FNV-1a over its UTF-8 bytes, modulo 256, as two hex digits. */
export function shardOf(path: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(path)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return (hash % SHARD_COUNT).toString(16).padStart(2, "0");
}

/** The asset that holds a path's entry, relative to the site's root: _m/3f.json. */
export function shardFile(path: string): string {
  return `${SHARD_FOLDER}/${shardOf(path)}.json`;
}

export function isInR2(path: string): boolean {
  return R2_FOLDERS.some((folder) => path.startsWith(`${folder}/`));
}

export function blobKey(sha256: string): string {
  return `blobs/${sha256}`;
}
