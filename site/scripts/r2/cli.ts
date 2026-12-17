/** Runs a command-line tool: an error ends it with its message only, so nothing of a request gets into the logs. */
export async function main(name: string, usage: string, run: () => Promise<void>): Promise<void> {
  if (process.argv.includes("--help")) {
    console.log(usage);
    return;
  }
  try {
    await run();
  } catch (error) {
    console.error(`${name}: ${error instanceof Error ? error.message || error.name : error}`);
    process.exit(1);
  }
}

export function required(value: string | undefined, usage: string): string {
  if (!value) throw new Error(`missing argument\n${usage}`);
  return value;
}
