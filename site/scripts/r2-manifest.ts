/** The record of builds and deploys kept in R2, under manifests/. */
import { readFileSync, writeFileSync } from "node:fs";

import { main, required } from "./r2/cli";
import { getManifest, putManifest, readDeploys, recordDeploy } from "./r2/deploys";
import { r2Store } from "./r2/store";
import { missingBlobs } from "./r2/upload";

const USAGE = `bun scripts/r2-manifest.ts <command>
  put <manifest.json> <commit>   keep a build's manifest (before it goes live)
  log <commit> <version>         add a line to deployed.log (after it went live)
  get <commit> <file>            fetch a build's manifest, checking that R2 has all its files
  previous <version>             the last deployed Worker version other than this one`;

await main("r2-manifest", USAGE, async () => {
  const [command, ...args] = process.argv.slice(2);
  const [first, second] = args;
  const store = r2Store(process.env);
  switch (command) {
    case "put":
      await putManifest(store, readFileSync(required(first, USAGE), "utf8"), required(second, USAGE));
      break;
    case "log":
      await recordDeploy(store, {
        time: new Date().toISOString(),
        commit: required(first, USAGE),
        version: required(second, USAGE),
      });
      break;
    case "get": {
      const { text, manifest } = await getManifest(store, required(first, USAGE));
      const missing = await missingBlobs(manifest, store);
      if (missing.length > 0) {
        throw new Error(`${missing.length} of this build's files are no longer in R2; use redeploy-release instead`);
      }
      writeFileSync(required(second, USAGE), text);
      break;
    }
    case "previous": {
      const live = required(first, USAGE);
      const previous = (await readDeploys(store)).findLast((deploy) => deploy.version !== live);
      if (!previous) throw new Error("no earlier deploy is recorded; name the version");
      console.log(previous.version);
      break;
    }
    default:
      throw new Error(`unknown command\n${USAGE}`);
  }
});
