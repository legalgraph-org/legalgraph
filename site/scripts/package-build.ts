/**
 * bun run package: after `astro build`, turns site/dist into what is deployed.
 *
 *   site/dist/                          the static assets, with the manifest's shards in _m/
 *   site/dist-r2/                       the graph's files, for R2
 *   site/build/manifest.json            path → SHA-256, size, content type of every file in dist-r2/
 *   site/build/site-build.tar.zst       all three in one file: what CI tests, deploys and releases
 *   site/build/site-build.tar.zst.sha256
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { listFiles, megabytes, sha256OfFile } from "./r2/files";
import { formatManifest } from "./r2/manifest";
import { buildManifest, limitProblems, split, writeShards } from "./r2/package";

const [dist, distR2, build] = ["dist", "dist-r2", "build"].map((folder) => resolve(folder)) as [string, string, string];
const archive = "site-build.tar.zst";

// Cloudflare's own CI would put this build live without its files being in R2: every page of the graph
// would answer 503. Deploys go through GitHub Actions.
if (process.env.WORKERS_CI) {
  console.error("package: deploys run in GitHub Actions; switch off Workers Builds for this Worker");
  process.exit(1);
}

rmSync(build, { recursive: true, force: true });
mkdirSync(build);
split(dist, distR2);
const files = await buildManifest(distR2);
writeFileSync(`${build}/manifest.json`, formatManifest(files));
writeShards(files, dist);

const assets = listFiles(dist);
const problems = limitProblems(assets, listFiles(distR2));
if (problems.length > 0) {
  console.error(problems.map((problem) => `package: ${problem}`).join("\n"));
  process.exit(1);
}

execFileSync(
  "tar",
  ["--zstd", "-cf", `${build}/${archive}`, "-C", resolve("."), "dist", "dist-r2", "-C", build, "manifest.json"],
  // Without this, macOS adds its extended attributes as extra ._ files.
  { stdio: "inherit", env: { ...process.env, COPYFILE_DISABLE: "1" } },
);
writeFileSync(`${build}/${archive}.sha256`, `${await sha256OfFile(`${build}/${archive}`)}  ${archive}\n`);

const bytes = Object.values(files).reduce((sum, [, size]) => sum + size, 0);
console.log(
  `✔ ${assets.length} static assets in dist; ${Object.keys(files).length} files (${megabytes(bytes)}) for R2 in dist-r2; ` +
    `${archive} ${megabytes(statSync(`${build}/${archive}`).size)}`,
);
