import type { ManifestEntry } from "../../src/lib/manifest-shard";
import { forEachParallel, sha256 } from "./files";
import type { Manifest } from "./manifest";

/** One request and what it must return. Type and content are only checked for files of the manifest. */
export interface Check {
  path: string;
  accept: string;
  status: number;
  contentType?: string;
  sha256?: string;
  size?: number;
}

export interface Mismatch {
  check: Check;
  problem: string;
}

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const TURTLE = "text/turtle";

function encode(path: string): string {
  return `/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The requests that return a file: its address, and for a resource's Turtle also the negotiated one. */
export function checksFor(path: string, [hash, size, contentType]: ManifestEntry): Check[] {
  const expected = { status: 200, contentType, sha256: hash, size };
  const checks: Check[] = [{ path: encode(path.replace(/\.html$/, "")), accept: BROWSER, ...expected }];
  const resource = /^((?:id|vocab)\/[^.]+)\.ttl$/.exec(path)?.[1];
  if (resource) checks.push({ path: encode(resource), accept: TURTLE, ...expected });
  return checks;
}

/** A line of key-urls.txt: "<status> <path>". Files of the manifest are checked in full. */
export function checksForKeyUrl(line: string, manifest: Manifest): Check[] {
  const match = /^(\d{3}) (\/\S*)$/.exec(line);
  if (!match) throw new Error(`key URLs: cannot read "${line}"`);
  const status = Number(match[1]);
  const path = decodeURIComponent(match[2].slice(1));
  const files = [path, `${path}.html`, `${path}.ttl`].filter((file) => Object.hasOwn(manifest.files, file));
  if (status === 200 && files.length > 0) {
    return files.flatMap((file) => checksFor(file, manifest.files[file]));
  }
  return [{ path: match[2], accept: BROWSER, status }];
}

export function sample<T>(items: T[], count: number): T[] {
  const pool = [...items];
  for (let i = 0; i < Math.min(count, pool.length); i++) {
    const j = i + Math.floor(Math.random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}

/**
 * The service token that gets past Cloudflare Access, which guards the addresses of versions that are not
 * live. legalgraph.org itself needs none.
 */
export function accessHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const { CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = env;
  return id && secret ? { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret } : {};
}

/**
 * How a file's content is checked. "bytes": the body must be the build's, byte for byte; for a candidate, on its
 * own address, where nothing is added. "identity": the Worker must say it served the build's file
 * (X-Content-Sha256); for legalgraph.org, where Cloudflare may change a body on its way out (AI Search, Web
 * Analytics, depending on the zone's settings), after the candidate check has compared that same version's
 * bytes. A file in R2 never changes, so the right file is the right content.
 */
export type ContentCheck = "bytes" | "identity";

interface Outcome {
  problem?: string;
  /** In identity mode: the right file, but Cloudflare changed its body; its size as received. */
  changedSize?: number;
}

function checkContent(check: Check, response: Response, body: Uint8Array, mode: ContentCheck): Outcome {
  if (check.sha256 === undefined) return {};
  const same = sha256(body) === check.sha256;
  if (mode === "bytes") return same ? {} : { problem: `other content than in the build (${body.length} bytes)` };
  const served = response.headers.get("X-Content-Sha256");
  if (served !== check.sha256) return { problem: served ? "another file than in the build" : "no X-Content-Sha256" };
  return same ? {} : { changedSize: body.length };
}

async function outcomeOf(base: string, check: Check, get: typeof fetch, mode: ContentCheck): Promise<Outcome> {
  let response: Response;
  let body: Uint8Array;
  try {
    response = await get(new URL(check.path, base), {
      headers: { ...accessHeaders(), Accept: check.accept, "Cache-Control": "no-cache" },
      redirect: "manual",
      signal: AbortSignal.timeout(60_000),
    });
    body = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    return { problem: `no response (${error instanceof Error ? error.message : String(error)})` };
  }
  if (response.status !== check.status) return { problem: `status ${response.status}, expected ${check.status}` };
  const type = response.headers.get("Content-Type");
  if (check.contentType !== undefined && type !== check.contentType) {
    return { problem: `type ${type}, expected ${check.contentType}` };
  }
  return checkContent(check, response, body, mode);
}

export interface ParityOptions {
  parallel?: number;
  /** Failed checks are repeated this often: a new version takes some seconds to reach every Cloudflare location. */
  retries?: number;
  retryDelayMs?: number;
  get?: typeof fetch;
  content?: ContentCheck;
  /** Called for a file that is right but whose body Cloudflare changed (identity mode only). */
  onChanged?: (check: Check, size: number) => void;
}

export async function runChecks(base: string, checks: Check[], options: ParityOptions = {}): Promise<Mismatch[]> {
  const { parallel = 16, retries = 3, retryDelayMs = 5_000, get = fetch, content = "bytes", onChanged } = options;
  let pending = checks;
  for (let attempt = 0; ; attempt++) {
    const failed: Mismatch[] = [];
    await forEachParallel(pending, parallel, async (check) => {
      const { problem, changedSize } = await outcomeOf(base, check, get, content);
      if (problem !== undefined) failed.push({ check, problem });
      else if (changedSize !== undefined) onChanged?.(check, changedSize);
    });
    if (failed.length === 0 || attempt === retries) return failed;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    pending = failed.map(({ check }) => check);
  }
}

/** Waits until the address answers with the given build several times in a row. False if it does not in time. */
export async function waitForBuild(base: string, path: string, build: string, timeoutMs = 120_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (let inARow = 0; inARow < 5;) {
    if (Date.now() > deadline) return false;
    const response = await fetch(new URL(path, base), {
      method: "HEAD",
      redirect: "manual",
      headers: accessHeaders(),
    }).catch(() => undefined);
    inARow = response?.headers.get("X-Build-Id") === build ? inARow + 1 : 0;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return true;
}
