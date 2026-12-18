const STATUS_HINTS: Record<number, string> = {
  401: "R2 does not know these credentials: check R2_ACCESS_KEY_ID (the token's Access Key ID) and R2_SECRET_ACCESS_KEY",
  403: "R2 refused: the R2 token may not cover this bucket, or R2_SECRET_ACCESS_KEY does not match R2_ACCESS_KEY_ID",
  404: "not found: is the bucket name right?",
};

/** The error as one line: its message, and for a failed request its HTTP status. Never the request itself. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  const message = error.message && error.message !== "UnknownError" ? error.message : error.name;
  return status ? `HTTP ${status}${STATUS_HINTS[status] ? `, ${STATUS_HINTS[status]}` : ""} (${message})` : message;
}

/** Runs a command-line tool: an error ends it with its message only, so nothing of a request gets into the logs. */
export async function main(name: string, usage: string, run: () => Promise<void>): Promise<void> {
  if (process.argv.includes("--help")) {
    console.log(usage);
    return;
  }
  try {
    await run();
  } catch (error) {
    console.error(`${name}: ${describeError(error)}`);
    process.exit(1);
  }
}

export function required(value: string | undefined, usage: string): string {
  if (!value) throw new Error(`missing argument\n${usage}`);
  return value;
}
