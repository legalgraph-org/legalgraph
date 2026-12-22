// scripts/go-live.sh, switch-version.sh and upload-candidate.sh with stand-ins for wrangler and the R2 tools: which version ends up
// live, and what is recorded, when things go right and when they do not.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "bun:test";

const OLD = "00000000-0000-4000-8000-000000000001";
const NEW = "00000000-0000-4000-8000-000000000002";
const COMMIT = "c".repeat(40);

// Keeps the live version in ./live and every call in ./calls.
const WRANGLER = `#!/usr/bin/env bash
echo "wrangler $*" >> calls
case "$1 $2" in
  "deployments status") echo "{\\"versions\\":[{\\"version_id\\":\\"$(cat live)\\",\\"percentage\\":100}]}" ;;
  "versions view") echo "{\\"annotations\\":{\\"workers/message\\":\\"$MESSAGE\\"}}" ;;
  "versions deploy") [[ "$3" == "$FAIL_DEPLOY@100%" ]] && exit 1; echo "\${3%@*}" > live ;;
  "versions upload") echo '{"type":"version-upload","version_id":"${NEW}"}' > "$WRANGLER_OUTPUT_FILE_PATH" ;;
esac
`;
const BUN = `#!/usr/bin/env bash
echo "bun $*" >> calls
case "$1 $2" in
  "scripts/url-parity.ts "*) exit "\${PARITY:-0}" ;;
  "scripts/r2-manifest.ts log") exit "\${LOG:-0}" ;;
  "scripts/r2-manifest.ts get") exit "\${GET:-0}" ;;
  "scripts/r2-manifest.ts previous") echo "${OLD}" ;;
esac
`;

// The Cloudflare API: the Worker's versions, with the commit in each one's message, and its subdomain.
const CURL = `#!/usr/bin/env bash
echo "curl \${@: -1}" >> calls
case "\${@: -1}" in
  */versions\\?deployable=true) echo "{\\"result\\":{\\"items\\":$VERSIONS}}" ;;
  */workers/workers/legalgraph) echo '{"result":{"subdomain":{"preview_url_suffix":"-legalgraph.example.workers.dev"}}}' ;;
  *) exit 22 ;;
esac
`;

function run(script: string, env: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), "legalgraph-live-"));
  for (const [file, text] of [
    ["node_modules/.bin/wrangler", WRANGLER],
    ["bin/bun", BUN],
    ["bin/curl", CURL],
  ] as const) {
    mkdirSync(join(cwd, file, ".."), { recursive: true });
    writeFileSync(join(cwd, file), text);
    chmodSync(join(cwd, file), 0o755);
  }
  mkdirSync(join(cwd, "scripts"));
  execFileSync("cp", [resolve("scripts/go-live.sh"), join(cwd, "scripts")]);
  writeFileSync(join(cwd, "live"), env.LIVE ?? OLD);
  writeFileSync(join(cwd, "wrangler.jsonc"), '{\n  "name": "legalgraph",\n  "main": "worker/index.ts",\n}\n');
  const { status, stdout } = spawnSync("bash", [resolve(`scripts/${script}`)], {
    cwd,
    encoding: "utf8",
    env: { PATH: `${join(cwd, "bin")}:${process.env.PATH}`, TMPDIR: tmpdir(), ...env },
  });
  const calls = existsSync(join(cwd, "calls")) ? readFileSync(join(cwd, "calls"), "utf8") : "";
  return { status, stdout, calls, live: readFileSync(join(cwd, "live"), "utf8").trim() };
}

const hasJq = spawnSync("jq", ["--version"]).status === 0;
describe.skipIf(!hasJq && !process.env.CI)("go-live.sh", () => {
  const go = (env: Record<string, string> = {}) =>
    run("go-live.sh", { VERSION_ID: NEW, COMMIT, MANIFEST: "m.json", CONFIG: "wrangler.jsonc", ...env });

  it("puts the version live, checks it and records it", () => {
    const { status, live, calls } = go({ CHANGED: "changed.txt" });
    expect([status, live]).toEqual([0, NEW]);
    expect(calls).toContain(
      `url-parity.ts https://legalgraph.org m.json --identity --report /dev/null --wait-build ${COMMIT} --paths changed.txt --max-paths 50`,
    );
    expect(calls).toContain(`r2-manifest.ts log ${COMMIT} ${NEW}`);
  });

  it("switches back when the check fails, and records nothing", () => {
    const { status, live, calls } = go({ PARITY: "1" });
    expect([status, live]).toEqual([1, OLD]);
    expect(calls).not.toContain("r2-manifest.ts log");
  });

  it("switches back when the deploy fails", () => {
    expect(go({ FAIL_DEPLOY: NEW })).toMatchObject({ status: 1, live: OLD });
  });

  it("says so when switching back fails too", () => {
    const { status, stdout } = go({ PARITY: "1", FAIL_DEPLOY: OLD });
    expect(status).toBe(1);
    expect(stdout).toContain("The rollback failed as well");
  });

  it("keeps a working version live when only the record fails", () => {
    const { status, live, stdout } = go({ LOG: "1" });
    expect([status, live]).toEqual([1, NEW]);
    expect(stdout).toContain("not in deployed.log");
  });
});

describe.skipIf(!hasJq && !process.env.CI)("switch-version.sh", () => {
  it("goes to the version before the live one", () => {
    const { status, live, calls } = run("switch-version.sh", { LIVE: NEW, MESSAGE: COMMIT });
    expect([status, live]).toEqual([0, OLD]);
    expect(calls).toContain(`r2-manifest.ts get ${COMMIT}`);
    expect(calls).toContain(`r2-manifest.ts log ${COMMIT} ${OLD}`);
  });

  it("changes nothing when R2 no longer has the version's files", () => {
    expect(run("switch-version.sh", { LIVE: NEW, VERSION_ID: OLD, MESSAGE: COMMIT, GET: "1" })).toMatchObject({
      status: 1,
      live: NEW,
    });
  });

  it("can go back to a version from before the files moved to R2", () => {
    const { status, live, calls } = run("switch-version.sh", { LIVE: NEW, VERSION_ID: OLD, MESSAGE: "" });
    expect([status, live]).toEqual([0, OLD]);
    expect(calls).not.toContain("--wait-build");
    expect(calls).toContain(`r2-manifest.ts log - ${OLD}`);
  });

  it("takes nothing but a version ID", () => {
    expect(run("switch-version.sh", { LIVE: NEW, VERSION_ID: "x; rm -rf /", MESSAGE: "" })).toMatchObject({
      status: 1,
      live: NEW,
    });
  });
});

describe.skipIf(!hasJq && !process.env.CI)("upload-candidate.sh", () => {
  const version = (id: string, commit: string, created: string) => ({
    id,
    annotations: { "workers/message": commit },
    metadata: { created_on: created },
  });
  const upload = (versions: unknown[], env: Record<string, string> = {}) =>
    run("upload-candidate.sh", {
      COMMIT,
      CONFIG: "wrangler.jsonc",
      MANIFEST: "m.json",
      BUILD_FILES: "dist-r2",
      CHANGED: "changed.txt",
      VERSIONS: JSON.stringify(versions),
      CLOUDFLARE_API_TOKEN: "token",
      CLOUDFLARE_ACCOUNT_ID: "account",
      ...env,
    });

  it("uploads a new version that serves no traffic, and checks it at its own address", () => {
    const { status, stdout, calls, live } = upload([version(OLD, "d".repeat(40), "2026-12-01")]);
    expect([status, live]).toEqual([0, OLD]);
    expect(calls).toContain(
      `wrangler versions upload --var BUILD_ID:${COMMIT} --message ${COMMIT} --preview-alias candidate`,
    );
    expect(calls).not.toContain("versions deploy");
    expect(stdout).toContain(`version_id=${NEW}`);
    expect(calls).toContain(
      `url-parity.ts https://${NEW.slice(0, 8)}-legalgraph.example.workers.dev m.json --wait-build ${COMMIT}`,
    );
    expect(calls.indexOf("r2-upload.ts")).toBeLessThan(calls.indexOf("versions upload"));
  });

  it("checks the version already uploaded from the commit again, rather than uploading another", () => {
    const tested = "00000000-0000-4000-8000-00000000000a";
    const { status, stdout, calls } = upload([
      version(OLD, COMMIT, "2026-12-01"),
      version(tested, COMMIT, "2026-12-02"),
      version(NEW, "d".repeat(40), "2026-12-03"),
    ]);
    expect(status).toBe(0);
    expect(calls).not.toContain("versions upload");
    expect(stdout).toContain(`version_id=${tested}`);
    expect(calls).toContain(`https://${tested.slice(0, 8)}-legalgraph.example.workers.dev`);
  });

  it("reuses the candidate of a commit with the same files, such as the one a pull request merged", () => {
    const merged = "e".repeat(40);
    const tested = "00000000-0000-4000-8000-00000000000b";
    const { status, stdout, calls } = upload(
      [version(tested, merged, "2026-12-02"), version(OLD, "d".repeat(40), "2026-12-03")],
      {
        SAME_TREE: merged,
      },
    );
    expect(status).toBe(0);
    expect(calls).not.toContain("versions upload");
    expect(stdout).toContain(`version_id=${tested}`);
    expect(stdout).toContain(`build_commit=${merged}`);
    expect(calls).toContain(`--wait-build ${merged}`);
  });

  it("names the commit itself as the build's when it uploads a new version", () => {
    expect(upload([]).stdout).toContain(`build_commit=${COMMIT}`);
  });

  it("fails when the candidate does not pass its check", () => {
    expect(upload([], { PARITY: "1" })).toMatchObject({ status: 1, live: OLD });
  });

  it("keeps the API token out of the command line", () => {
    expect(upload([]).calls).not.toContain("token");
  });
});
