import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { blobKey } from "../../src/lib/manifest-shard";
import { forEachParallel, megabytes, sha256 } from "./files";
import { distinctBlobs, type Manifest } from "./manifest";
import type { BlobStore } from "./store";

const PARALLEL = 16;
/** More than this in one run is a first upload, or a mistake. */
export const UPLOAD_BUDGET = 50_000;

export interface UploadOptions {
  dryRun?: boolean;
  full?: boolean;
  budget?: number;
  log?: (line: string) => void;
}

/** The blobs of a build that the bucket lacks, with a path each one is at. */
export async function missingBlobs(manifest: Manifest, store: BlobStore): Promise<[sha256: string, path: string][]> {
  const missing: [string, string][] = [];
  await forEachParallel(distinctBlobs(manifest), PARALLEL, async ([hash, { path }]) => {
    if (!(await store.exists(blobKey(hash)))) missing.push([hash, path]);
  });
  return missing;
}

/** Adds the blobs the bucket lacks. Never overwrites or deletes one, so what is live does not change. */
export async function uploadBlobs(manifest: Manifest, distR2: string, store: BlobStore, options: UploadOptions = {}): Promise<number> {
  const { dryRun = false, full = false, budget = UPLOAD_BUDGET, log = console.log } = options;
  const total = distinctBlobs(manifest).size;
  const missing = await missingBlobs(manifest, store);
  const bytes = missing.reduce((sum, [, path]) => sum + manifest.files[path]![1], 0);
  log(
    `${Object.keys(manifest.files).length} paths, ${total} different contents: ` +
      `${total - missing.length} already in R2, ${missing.length} to upload (${megabytes(bytes)})`,
  );
  if (missing.length > budget && !full) {
    const problem = `${missing.length} uploads are more than the ${budget} allowed in one run; pass --full if that is intended`;
    if (!dryRun) throw new Error(problem);
    log(`Note: ${problem}`);
  }
  if (dryRun) return 0;

  let uploaded = 0;
  await forEachParallel(missing, PARALLEL, async ([hash, path]) => {
    const body = await readFile(join(distR2, path));
    if (sha256(body) !== hash) {
      throw new Error(`${path} does not match its SHA-256 in the manifest; nothing was uploaded for it`);
    }
    if (await store.create(blobKey(hash), body, manifest.files[path]![2])) uploaded++;
  });
  log(`Uploaded ${uploaded}`);
  return uploaded;
}
