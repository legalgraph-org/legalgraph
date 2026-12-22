import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  isInR2,
  R2_FOLDERS,
  SHARD_COUNT,
  SHARD_FOLDER,
  shardOf,
  type ManifestFiles,
} from "../../src/lib/manifest-shard";
import { forEachParallel, listFiles, megabytes, sha256OfFile, type FileSize } from "./files";
import { contentTypeOf } from "./manifest";

const MiB = 1024 ** 2;

export const LIMITS = {
  /** Well under the 20,000 files Workers Free allows per version. */
  assetFiles: 2_000,
  /** Cloudflare's own limit is 25 MiB. */
  assetBytes: 20 * MiB,
  /** One R2 upload without multipart takes 5 GiB. */
  blobBytes: 4 * 1024 * MiB,
  /** The graph view loads graph-index.json whole. */
  graphIndexBytes: 10 * MiB,
};

/** Moves the folders served from R2 out of dist/ into distR2/, and checks that no file got lost. */
export function split(dist: string, distR2: string): void {
  if (!R2_FOLDERS.some((folder) => existsSync(join(dist, folder)))) {
    throw new Error(`${dist} has none of ${R2_FOLDERS.join(", ")}: build the site first (astro build)`);
  }
  const before = listFiles(dist).map((file) => file.path);
  rmSync(distR2, { recursive: true, force: true });
  mkdirSync(distR2, { recursive: true });
  for (const folder of R2_FOLDERS) {
    if (existsSync(join(dist, folder))) renameSync(join(dist, folder), join(distR2, folder));
  }
  const assets = listFiles(dist).map((file) => file.path);
  const blobs = listFiles(distR2).map((file) => file.path);
  const after = [...assets, ...blobs].sort();
  if (assets.some(isInR2) || !blobs.every(isInR2) || after.join("\n") !== before.sort().join("\n")) {
    throw new Error("splitting the build lost, duplicated or misplaced files");
  }
}

export async function buildManifest(distR2: string): Promise<ManifestFiles> {
  const files: ManifestFiles = {};
  await forEachParallel(listFiles(distR2), 32, async ({ path, size }) => {
    files[path] = [await sha256OfFile(join(distR2, path)), size, contentTypeOf(path)];
  });
  return files;
}

/** The manifest in 256 shards, including empty ones: the number of files never changes. */
export function writeShards(files: ManifestFiles, dist: string): void {
  const shards = new Map<string, ManifestFiles>();
  for (let i = 0; i < SHARD_COUNT; i++) shards.set(i.toString(16).padStart(2, "0"), {});
  for (const path of Object.keys(files).sort()) {
    shards.get(shardOf(path))![path] = files[path]!;
  }
  const folder = join(dist, SHARD_FOLDER);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  for (const [name, shard] of shards) {
    writeFileSync(join(folder, `${name}.json`), JSON.stringify(shard));
  }
}

function biggestFolders(files: FileSize[]): string {
  const counts = new Map<string, number>();
  for (const { path } of files) {
    const folder = path.includes("/") ? `${path.slice(0, path.indexOf("/"))}/` : "(top level)";
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([folder, count]) => `${folder} ${count}`)
    .join(", ");
}

/** What would make the deploy fail or the site slow, before anything is uploaded. */
export function limitProblems(assets: FileSize[], blobs: FileSize[]): string[] {
  const problems: string[] = [];
  if (assets.length > LIMITS.assetFiles) {
    problems.push(
      `dist has ${assets.length} files, the limit is ${LIMITS.assetFiles}. Biggest folders: ${biggestFolders(assets)}. ` +
        "Files that grow with the graph belong in R2 (R2_FOLDERS in src/lib/manifest-shard.ts)",
    );
  }
  for (const { path, size } of assets) {
    if (size > LIMITS.assetBytes)
      problems.push(`dist/${path} is ${megabytes(size)}, over the 20 MiB limit for an asset`);
    if (path === "graph-index.json" && size > LIMITS.graphIndexBytes) {
      problems.push(`graph-index.json is ${megabytes(size)}: the graph view loads it whole, so it has to be split`);
    }
  }
  for (const { path, size } of blobs) {
    if (size > LIMITS.blobBytes)
      problems.push(`dist-r2/${path} is ${megabytes(size)}: over 4 GiB needs multipart uploads`);
  }
  return problems;
}
