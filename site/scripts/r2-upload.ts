/** Adds a build's files to R2, each under the SHA-256 of its content. The live site does not change. */
import { parseArgs } from "node:util";

import { main, required } from "./r2/cli";
import { readManifest } from "./r2/manifest";
import { configuredBucket, missingVariables, r2Store, type BlobStore } from "./r2/store";
import { uploadBlobs } from "./r2/upload";

const USAGE = `bun scripts/r2-upload.ts <manifest.json> <dist-r2> [--dry-run] [--full]
  --dry-run  count what is missing in R2; without credentials, as if the bucket were empty
  --full     allow more than 50,000 uploads`;

const emptyBucket = { exists: async () => false } as unknown as BlobStore;

await main("r2-upload", USAGE, async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "dry-run": { type: "boolean" }, full: { type: "boolean" } },
  });
  const manifest = readManifest(required(positionals[0], USAGE));
  const distR2 = required(positionals[1], USAGE);
  const dryRun = values["dry-run"];
  const offline = dryRun && missingVariables(process.env).length > 0;
  if (offline) {
    console.log("No R2 credentials: counting as if the bucket were empty");
  } else if (process.env.R2_BUCKET && process.env.R2_BUCKET !== configuredBucket()) {
    throw new Error("R2_BUCKET is not the bucket the Worker reads from (bucket_name in site/wrangler.jsonc)");
  }
  await uploadBlobs(manifest, distR2, offline ? emptyBucket : r2Store(process.env), { dryRun, full: values.full });
});
