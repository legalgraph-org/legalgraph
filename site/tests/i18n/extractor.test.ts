import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "bun:test";

import { extractMessages, type ExtractionProblem } from "../../scripts/i18n/extractor";
import { translatableSources } from "../../scripts/i18n/sources";

const fixture = (name: string) => {
  const path = join("tests/i18n/fixtures", name);
  return { path, source: readFileSync(path, "utf8") };
};

// Extraction is async, and describe() does not wait for its callback: each block's input is extracted
// at the top level of the module, before the blocks are collected.
const page = fixture("Page.astro");
const extractedPage = await extractMessages(page.path, page.source);

describe("extractMessages (.astro)", () => {
  const { path } = page;
  const { messages, problems } = extractedPage;

  it("finds calls in frontmatter and template, with context and source lines", () => {
    expect(messages).toEqual([
      { msgid: "Frontmatter message", reference: `${path}:5` },
      { msgid: "Menu", reference: `${path}:6` },
      { msgid: "Close", reference: `${path}:6` },
      { msgid: "Free", context: "pricing", reference: `${path}:10` },
      { msgid: "In the template", reference: `${path}:10` },
      { msgid: "Nested in a map", reference: `${path}:11` },
      { msgid: "Backtick without placeholders", reference: `${path}:12` },
    ]);
  });

  it("rejects a multi-line literal and allows passing t on under its own name", () => {
    expect(problems).toEqual([
      expect.objectContaining({
        severity: "error",
        message: "multi-line message literals are not allowed",
      }),
    ]);
  });
});

const violations = fixture("violations.ts");
const extractedViolations = await extractMessages(violations.path, violations.source);

describe("extractMessages (rule violations)", () => {
  const { path } = violations;
  const { messages, problems } = extractedViolations;
  const errors = problems.filter((p) => p.severity === "error").map((p) => `${p.reference} ${p.message}`);

  it("reports non-literal arguments", () => {
    const literalErrors = errors.filter((e) => e.includes("must be string literals"));
    expect(literalErrors.map((e) => e.split(" ")[0])).toEqual([`${path}:8`, `${path}:9`, `${path}:10`, `${path}:14`]);
  });

  it("reports every way of renaming t", () => {
    const renames = errors.filter((e) => e.includes("must not be renamed"));
    expect(renames.map((e) => e.split(" ")[0])).toEqual([`${path}:4`, `${path}:5`, `${path}:6`]);
  });

  it("does not extract calls made through another name", () => {
    expect(messages.map((m) => m.msgid)).not.toContain("Aliased");
    expect(messages.map((m) => m.msgid)).not.toContain("Renamed");
  });
});

const long = fixture("long.ts");
const extractedLong = await extractMessages(long.path, long.source);

describe("extractMessages (length)", () => {
  const { messages, problems } = extractedLong;

  it("extracts a long message but warns", () => {
    expect(messages).toHaveLength(1);
    expect(problems).toEqual([expect.objectContaining({ severity: "warning" })]);
  });
});

const spacingPath = "src/Spacing.ts";
const extractedSpacing = await extractMessages(spacingPath, 'const s = t(" (translation)");\n');

describe("extractMessages (edge whitespace)", () => {
  const path = spacingPath;
  const { messages, problems } = extractedSpacing;

  it("rejects a message that starts or ends with whitespace", () => {
    expect(messages).toEqual([]);
    expect(problems).toEqual([expect.objectContaining({ severity: "error", reference: `${path}:1` })]);
  });
});

const awaitScriptPath = "tests/i18n/fixtures/AwaitScript.astro";
const extractedAwaitScript = await extractMessages(
  awaitScriptPath,
  [
    "---",
    'const title = t("Graph");',
    "---",
    "<h1>{title}</h1>",
    "<script>",
    "  const data = await fetch('/data.json');",
    "  console.log(data);",
    "</script>",
    "",
  ].join("\n"),
);

describe("extractMessages (client script with top-level await)", () => {
  const path = awaitScriptPath;
  const { messages, problems } = extractedAwaitScript;

  it("parses a module script that awaits at its top level", () => {
    expect(problems).toEqual([]);
    expect(messages).toEqual([{ msgid: "Graph", reference: `${path}:2` }]);
  });
});

const sourceErrors: ExtractionProblem[] = [];
for (const path of translatableSources(process.cwd())) {
  const { problems } = await extractMessages(path, readFileSync(path, "utf8"));
  sourceErrors.push(...problems.filter((problem) => problem.severity === "error"));
}

describe("extractMessages (every site source)", () => {
  const errors = sourceErrors;

  it("extracts every .astro and .ts file under src/ without an error", () => {
    expect(errors).toEqual([]);
  });
});
