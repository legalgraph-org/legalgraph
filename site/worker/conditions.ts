// Conditional and range requests for content whose ETag and size are known from the manifest.

export interface ByteRange {
  offset: number;
  length: number;
}

/** If-None-Match names this content. Compared weakly: Cloudflare turns the ETag of a compressed response into W/"…". */
export function isNotModified(headers: Headers, etag: string): boolean {
  const header = headers.get("If-None-Match");
  if (header === null) return false;
  return header.split(",").some((tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === etag);
}

/**
 * The single byte range asked for; undefined for the whole content. Several ranges, malformed ones and
 * an If-Range that names other content get the whole content, as RFC 9110 allows.
 */
export function parseRange(headers: Headers, size: number, etag: string): ByteRange | "unsatisfiable" | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(headers.get("Range")?.trim() ?? "");
  const condition = headers.get("If-Range");
  if (!match || (match[1] === "" && match[2] === "") || (condition !== null && condition !== etag)) {
    return undefined;
  }
  const [, first, last] = match;
  if (first === "") {
    const length = Math.min(Number(last), size);
    return length === 0 ? "unsatisfiable" : { offset: size - length, length };
  }
  const offset = Number(first);
  if (offset >= size) return "unsatisfiable";
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return end < offset ? undefined : { offset, length: end - offset + 1 };
}
