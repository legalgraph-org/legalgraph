// Serves the graph's files (/id/*, /vocab/*, /sources/*, /downloads/*, /graph-node/*, /graph-text/*)
// from R2. Everything else is a static asset, served without this Worker.
//
// Each file is stored once, under the SHA-256 of its content. Which content a path has is in the
// manifest, whose shards are static assets of this Worker version (src/lib/manifest-shard.ts): deploying
// a version, or rolling one back, switches every page at once.
//
// Content negotiation: a browser asking for /id/DE-DDG gets the HTML page; a client sending
// `Accept: text/turtle` (or application/n-triples, application/rdf+xml, application/ld+json) gets
// /id/DE-DDG.ttl.
import { blobKey, isInR2, shardFile, type ManifestEntry, type ManifestFiles } from "../src/lib/manifest-shard";
import { isNotModified, parseRange, type ByteRange } from "./conditions";

interface StoredBlob {
  body: ReadableStream;
}

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DATA: { get(key: string, options?: { range: ByteRange }): Promise<StoredBlob | null> };
  /** The commit this version was built from. */
  BUILD_ID: string;
}

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

const RDF_TYPES = /text\/turtle|application\/n-triples|application\/rdf\+xml|application\/ld\+json/;
const EXTENSION = /\.\w+$/;

// Parsed shards. An isolate runs one version of the Worker, so these never go stale.
const shards = new Map<string, ManifestFiles>();

async function find(path: string, request: Request, env: Env): Promise<ManifestEntry | undefined> {
  const file = shardFile(path);
  let shard = shards.get(file);
  if (!shard) {
    const response = await env.ASSETS.fetch(new Request(new URL(`/${file}`, request.url)));
    if (!response.ok) {
      throw new Error(`manifest shard ${file} not readable (${response.status})`);
    }
    shard = (await response.json()) as ManifestFiles;
    shards.set(file, shard);
  }
  return Object.hasOwn(shard, path) ? shard[path] : undefined;
}

/** The path as in the manifest: decoded, no leading or trailing slash. Undefined if it cannot be decoded. */
function manifestPath(pathname: string): string | undefined {
  try {
    return decodeURIComponent(pathname).replace(/^\//, "").replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/** The address a file is served at: pages without .html, as static assets are. */
function address(path: string): string {
  return `/${path
    .replace(/\.html$/, "")
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

/** The blob's bytes, from this data centre's cache or from R2. A blob never changes, so neither does its cache entry. */
async function readBlob(
  [sha256, size, contentType]: ManifestEntry,
  env: Env,
  ctx: Context,
): Promise<ReadableStream | null> {
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(`https://blob.cache/${sha256}?t=${encodeURIComponent(contentType)}`);
  const cached = await cache.match(key);
  if (cached?.body) {
    return cached.body;
  }
  const blob = await env.DATA.get(blobKey(sha256));
  if (!blob) {
    return null;
  }
  const stored = new Response(blob.body, {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(size),
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
  ctx.waitUntil(cache.put(key, stored.clone()));
  return stored.body;
}

/** The page exists, but not its content: not a 404, which would tell search engines that it is gone. */
function unavailable(reason: string): Response {
  console.error(reason);
  return new Response("This page is temporarily unavailable.\n", {
    status: 503,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "300",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

async function serve(
  entry: ManifestEntry,
  extra: HeadersInit,
  request: Request,
  env: Env,
  ctx: Context,
): Promise<Response> {
  const [sha256, size, contentType] = entry;
  const etag = `"${sha256}"`;
  const headers = new Headers(extra);
  headers.set("Content-Type", contentType);
  headers.set("ETag", etag);
  headers.set("Cache-Control", "public, max-age=3600");
  headers.set("Accept-Ranges", "bytes");
  headers.set("X-Build-Id", env.BUILD_ID);
  // Which file this is, in a header Cloudflare keeps: it drops the ETag when it changes an HTML page on its
  // way out (Web Analytics, AI Search), and the deploy check needs to know the right file was served.
  headers.set("X-Content-Sha256", sha256);

  if (isNotModified(request.headers, etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    headers.set("Content-Length", String(size));
    return new Response(null, { headers });
  }
  const range = parseRange(request.headers, size, etag);
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  const body = range ? (await env.DATA.get(blobKey(sha256), { range }))?.body : await readBlob(entry, env, ctx);
  if (!body) {
    return unavailable(`blob ${sha256} is in the manifest but not in R2`);
  }
  if (range) {
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  }
  headers.set("Content-Length", String(range ? range.length : size));
  return new Response(body, { status: range ? 206 : 200, headers });
}

async function respond(path: string, request: Request, env: Env, ctx: Context): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const common: Record<string, string> = { "Access-Control-Allow-Origin": "*" };
  const hasExtension = EXTENSION.test(path);
  const isResource = /^(id|vocab)\//.test(path);
  if (isResource) {
    common.Vary = "Accept";
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { ...common, Allow: "GET, HEAD" } });
  }

  if (isResource && !hasExtension && RDF_TYPES.test(request.headers.get("Accept") ?? "")) {
    const turtle = await find(`${path}.ttl`, request, env);
    if (turtle) {
      return serve(turtle, common, request, env, ctx);
    }
  }
  if (isResource && !hasExtension) {
    common.Link = `<${pathname.replace(/\/+$/, "")}.ttl>; rel="alternate"; type="text/turtle"`;
  }

  // Every file has an extension, so a path without one can only be a page.
  for (const candidate of hasExtension ? [path, `${path}.html`] : [`${path}.html`]) {
    const entry = await find(candidate, request, env);
    if (!entry) continue;
    const canonical = address(candidate);
    if (pathname !== canonical) {
      return new Response(null, { status: 307, headers: { ...common, Location: canonical + search } });
    }
    return serve(entry, common, request, env, ctx);
  }

  // Not in the manifest: the static 404 page (or the redirect of a folder's own address, /sources/).
  const missing = await env.ASSETS.fetch(request);
  const headers = new Headers(missing.headers);
  for (const [name, value] of Object.entries(common)) {
    headers.set(name, value);
  }
  return new Response(missing.body, { status: missing.status, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const path = manifestPath(new URL(request.url).pathname);
    if (path === undefined || !isInR2(path)) {
      return env.ASSETS.fetch(request);
    }
    try {
      return await respond(path, request, env, ctx);
    } catch (error) {
      return unavailable(error instanceof Error ? error.message : String(error));
    }
  },
};
