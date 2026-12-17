import { blobKey } from "../../src/lib/manifest-shard";
import { getManifest, NO_COMMIT, readDeploys } from "./deploys";
import { forEachParallel } from "./files";
import type { BlobStore, StoredObject } from "./store";

export const KEEP_DEPLOYS = 20;
export const KEEP_DAYS = 30;

export interface GcPlan {
  deploys: number;
  kept: { count: number; bytes: number };
  deletable: StoredObject[];
}

/**
 * Blobs that neither the last 20 deploys use nor were uploaded in the last 30 days. If any of those
 * deploys' manifests cannot be read, there is no plan: what it needs would be unknown.
 */
export async function planGc(store: BlobStore, now: Date): Promise<GcPlan> {
  const deploys = (await readDeploys(store)).slice(-KEEP_DEPLOYS);
  if (deploys.length === 0) {
    throw new Error("no deploy is recorded yet, so which blobs are in use is unknown");
  }
  const needed = new Set<string>();
  for (const commit of new Set(deploys.map((deploy) => deploy.commit))) {
    if (commit === NO_COMMIT) continue;
    const { manifest } = await getManifest(store, commit);
    for (const [sha256] of Object.values(manifest.files)) needed.add(blobKey(sha256));
  }
  const cutoff = now.getTime() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  const plan: GcPlan = { deploys: deploys.length, kept: { count: 0, bytes: 0 }, deletable: [] };
  for await (const object of store.list("blobs/")) {
    if (needed.has(object.key) || object.uploaded.getTime() >= cutoff) {
      plan.kept.count++;
      plan.kept.bytes += object.size;
    } else {
      plan.deletable.push(object);
    }
  }
  return plan;
}

export async function deleteBlobs(store: BlobStore, plan: GcPlan): Promise<void> {
  await forEachParallel(plan.deletable, 16, ({ key }) => store.remove(key));
}
