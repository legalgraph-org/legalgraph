import { sha256 } from "./files";
import { parseManifest, type Manifest } from "./manifest";
import type { BlobStore } from "./store";

/** One line per deploy, rollbacks included: time, commit, Worker version. The last line is what is live. */
export const DEPLOYED_LOG = "manifests/deployed.log";
/** Stands for the commit of a version from before the files moved to R2: it needs no blobs. */
export const NO_COMMIT = "-";

export interface Deploy {
  time: string;
  commit: string;
  version: string;
}

export function manifestKey(commit: string): string {
  return `manifests/${commit}.json`;
}

export function assertCommit(commit: string): void {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("expected a full commit SHA");
}

export function parseLog(text: string): Deploy[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [time, commit, version, ...rest] = line.split("\t");
      if (!time || !commit || !version || rest.length > 0) throw new Error(`${DEPLOYED_LOG}: cannot read "${line}"`);
      return { time, commit, version };
    });
}

export async function readDeploys(store: BlobStore): Promise<Deploy[]> {
  const log = await store.read(DEPLOYED_LOG);
  return log ? parseLog(log.text) : [];
}

export async function recordDeploy(store: BlobStore, deploy: Deploy): Promise<void> {
  if (deploy.commit !== NO_COMMIT) assertCommit(deploy.commit);
  const line = `${deploy.time}\t${deploy.commit}\t${deploy.version}\n`;
  parseLog(line);
  const log = await store.read(DEPLOYED_LOG);
  if (log) {
    await store.replace(DEPLOYED_LOG, log.text + line, "text/plain; charset=utf-8", log.version);
  } else if (!(await store.create(DEPLOYED_LOG, line, "text/plain; charset=utf-8"))) {
    throw new Error(`${DEPLOYED_LOG} was created by someone else meanwhile; run this again`);
  }
}

/** Keeps a build's manifest. One already there for the commit must be the same: earlier deploys rely on it. */
export async function putManifest(store: BlobStore, text: string, commit: string): Promise<void> {
  assertCommit(commit);
  parseManifest(text);
  if (await store.create(manifestKey(commit), text, "application/json")) return;
  const existing = await store.read(manifestKey(commit));
  if (!existing || sha256(existing.text) !== sha256(text)) {
    throw new Error(
      `${manifestKey(commit)} is already there with other contents: this commit was built before with another result. ` +
        "Find out why the build is not reproducible, or deploy a new commit",
    );
  }
}

export async function getManifest(store: BlobStore, commit: string): Promise<{ text: string; manifest: Manifest }> {
  assertCommit(commit);
  const stored = await store.read(manifestKey(commit));
  if (!stored) throw new Error(`${manifestKey(commit)} is not in the bucket`);
  return { text: stored.text, manifest: parseManifest(stored.text) };
}
