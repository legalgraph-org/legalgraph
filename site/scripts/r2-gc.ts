/** Reports, and with --delete removes, files in R2 that no recent deploy uses. */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { main } from "./r2/cli";
import { megabytes } from "./r2/files";
import { deleteBlobs, KEEP_DAYS, KEEP_DEPLOYS, planGc } from "./r2/gc";
import { r2Store } from "./r2/store";

const USAGE = `bun scripts/r2-gc.ts [--delete] [--report <file>]
  Without --delete, only reports. Kept: the files of the last ${KEEP_DEPLOYS} deploys, everything uploaded in
  the last ${KEEP_DAYS} days, and all of manifests/.`;

await main("r2-gc", USAGE, async () => {
  const { values } = parseArgs({ options: { delete: { type: "boolean" }, report: { type: "string" } } });
  const store = r2Store(process.env);
  const plan = await planGc(store, new Date());
  const bytes = plan.deletable.reduce((sum, object) => sum + object.size, 0);
  const summary =
    `${plan.kept.count} files (${megabytes(plan.kept.bytes)}) kept for the last ${plan.deploys} deploys and ${KEEP_DAYS} days; ` +
    `${plan.deletable.length} files (${megabytes(bytes)}) ${values.delete ? "to delete" : "could be deleted"}`;
  console.log(summary);
  if (values.report) {
    const lines = plan.deletable.map((object) => `${object.uploaded.toISOString()}\t${object.size}\t${object.key}`);
    writeFileSync(values.report, `${[summary, ...lines].join("\n")}\n`);
  }
  if (values.delete) {
    await deleteBlobs(store, plan);
    console.log(`Deleted ${plan.deletable.length}`);
  }
});
