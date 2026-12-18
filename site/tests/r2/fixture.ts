import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { parseConfigFileTextToJson } from "typescript";

import type { BlobStore, StoredObject } from "../../scripts/r2/store";

/** A small site as `astro build` leaves it, in a new temporary folder. */
export const SITE: Record<string, string> = {
  "404.html": "<h1>Not found</h1>",
  "en.html": "<h1>Home</h1>",
  "sources.html": "<p>Moved</p>",
  _headers: "/*\n  Access-Control-Allow-Origin: *\n",
  _redirects: "/sources /en/sources 301\n",
  "graph-index.json": "{}",
  "id/DE-DDG.html": "<h1>DDG</h1>",
  "id/DE-DDG.ttl": "lg:DE-DDG a lgo:LegalAct .",
  "id/DE-BÄO-s2a.html": "<h1>§ 2a BÄO</h1>",
  "id/DE-BÄO-s2a.ttl": "lg:DE-BÄO-s2a a lgo:Provision .",
  "id/LOST.html": "this blob is never uploaded",
  "vocab/Email.html": "<h1>Email</h1>",
  "vocab/Email.ttl": "lgv:Email a skos:Concept .",
  "vocab/Terms.ttl": "lgv:Terms a skos:ConceptScheme .",
  "graph-node/DE-DDG.json": '{"edges":[]}',
  "graph-text/DE-DDG.json": '{"text":"…"}',
  "sources/de/ddg/source.yaml": "id: de-ddg",
  "sources/de/ddg/ddg.xml": "<dokumente/>",
  "sources/de/ddg/notes.html": "<script>alert(1)</script>",
  "sources/us/ada/sec1.htm": "<p>Sec. 1</p>",
  "sources/fr/lcen/lcen.pdf": "%PDF-0123456789",
  "downloads/legalgraph.nt": "<a> <b> <c> .\n",
  "downloads/legalgraph.jsonld": "[]",
};

export function writeSite(files: Record<string, string> = SITE): string {
  const root = mkdtempSync(join(tmpdir(), "legalgraph-site-"));
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, "dist", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

export function parseJsonc(text: string): Record<string, any> {
  return parseConfigFileTextToJson("wrangler.jsonc", text).config;
}

/** A bucket in memory, with the times its objects were uploaded at. */
export class MemoryStore implements BlobStore {
  objects = new Map<string, { text: string; type: string; uploaded: Date; version: number }>();
  now = new Date("2026-12-17T12:00:00Z");

  async exists(key: string) {
    return this.objects.has(key);
  }
  async create(key: string, body: Uint8Array | string, type: string) {
    if (this.objects.has(key)) return false;
    this.objects.set(key, { text: Buffer.from(body).toString(), type, uploaded: this.now, version: 1 });
    return true;
  }
  async read(key: string) {
    const object = this.objects.get(key);
    return object && { text: object.text, version: String(object.version) };
  }
  async replace(key: string, text: string, type: string, version: string) {
    const object = this.objects.get(key);
    if (String(object?.version) !== version) throw new Error("precondition failed");
    this.objects.set(key, { text, type, uploaded: this.now, version: object!.version + 1 });
  }
  async *list(prefix: string): AsyncIterable<StoredObject> {
    for (const [key, { text, uploaded }] of this.objects) {
      if (key.startsWith(prefix)) yield { key, size: text.length, uploaded };
    }
  }
  async remove(key: string) {
    this.objects.delete(key);
  }
}
