/** Checks that a deployed version returns what is in the build: status, Content-Type and content. */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { main, required } from "./r2/cli";
import { readManifest } from "./r2/manifest";
import { checksFor, checksForKeyUrl, runChecks, sample, waitForBuild, type Check } from "./r2/parity";

const USAGE = `bun scripts/url-parity.ts <base-url> <manifest.json> [options]
  --paths <file>     check these files of the manifest (one path per line) …
  --max-paths <n>    … or a random n of them, if there are more
  --sample <n>       also check n random files of the manifest
  --key-urls <file>  the addresses always checked (default: scripts/key-urls.txt)
  --wait-build <id>  first wait until the site answers with this build (X-Build-Id)
  --report <file>    write the result as Markdown`;

const lines = (file: string) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));

await main("url-parity", USAGE, async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      paths: { type: "string" },
      "max-paths": { type: "string" },
      sample: { type: "string", default: "0" },
      "key-urls": { type: "string", default: "scripts/key-urls.txt" },
      "wait-build": { type: "string" },
      report: { type: "string" },
    },
  });
  const base = required(positionals[0], USAGE);
  const manifest = readManifest(required(positionals[1], USAGE));
  const all = Object.keys(manifest.files);

  const listed = values.paths ? lines(values.paths) : [];
  const limit = Number(values["max-paths"] ?? listed.length);
  const chosen = new Set([...sample(listed, limit), ...sample(all, Number(values.sample))]);
  const checks = new Map<string, Check>();
  for (const check of [
    ...lines(values["key-urls"]).flatMap((line) => checksForKeyUrl(line, manifest)),
    ...[...chosen].flatMap((path) => {
      const entry = manifest.files[path];
      if (!entry) throw new Error(`${path} is not in the manifest`);
      return checksFor(path, entry);
    }),
  ]) {
    checks.set(`${check.accept} ${check.path}`, check);
  }

  if (values["wait-build"] && !(await waitForBuild(base, checksFor(all[0]!, manifest.files[all[0]!]!)[0]!.path, values["wait-build"]))) {
    throw new Error(`${base} does not answer with build ${values["wait-build"]}`);
  }
  const mismatches = await runChecks(base, [...checks.values()]);
  const report = [
    `### ${base}: ${mismatches.length} mismatches in ${checks.size} requests`,
    "",
    ...(listed.length > limit ? [`Checked ${limit} of the ${listed.length} added and changed files, chosen at random.`, ""] : []),
    ...mismatches
      .slice(0, 200)
      .map(({ check, problem }) => `- \`${check.path}\` (${check.accept.split(",")[0]}): ${problem}`),
    "",
  ].join("\n");
  console.log(report);
  if (values.report) writeFileSync(values.report, report);
  if (mismatches.length > 0) process.exit(1);
});
