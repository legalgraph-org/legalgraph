/** Which files a build adds, changes and removes. Fails if more than 5% of the old ones are gone. */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { main, required } from "./r2/cli";
import { diffManifests, formatDiff, isMassRemoval } from "./r2/diff";
import { readManifest } from "./r2/manifest";

const USAGE = `bun scripts/manifest-diff.ts <old.json> <new.json> [--name <old build>] [--report <file>] [--paths <file>]
  --report  write the comparison as Markdown
  --paths   write the added and changed paths, one per line (for url-parity.ts)
  ALLOW_MASS_REMOVAL=true allows more than 5% removed`;

await main("manifest-diff", USAGE, async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, report: { type: "string" }, paths: { type: "string" } },
  });
  const [old, next] = [required(positionals[0], USAGE), required(positionals[1], USAGE)];
  const diff = diffManifests(readManifest(old), readManifest(next));
  const report = formatDiff(diff, values.name ?? old);
  console.log(report);
  if (values.report) writeFileSync(values.report, report);
  if (values.paths) writeFileSync(values.paths, [...diff.added, ...diff.changed].map((path) => `${path}\n`).join(""));
  if (isMassRemoval(diff) && process.env.ALLOW_MASS_REMOVAL !== "true") {
    throw new Error(
      `${diff.removed.length} of ${diff.previous} files would be removed, more than 5%. ` +
        "If that is intended, set the repository variable ALLOW_MASS_REMOVAL to true for this deploy",
    );
  }
});
