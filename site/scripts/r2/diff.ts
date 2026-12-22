import type { Manifest } from "./manifest";

export interface ManifestDiff {
  previous: number;
  added: string[];
  removed: string[];
  changed: string[];
}

/** More than this share of the old paths gone needs the owner's word (ALLOW_MASS_REMOVAL). */
export const MAX_REMOVED = 0.05;

// Persistent identifiers, linked from the graph and from other sites.
const isIdentifier = (path: string) => /^(id|vocab|sources)\//.test(path);

export function diffManifests(previous: Manifest, next: Manifest): ManifestDiff {
  const before = previous.files;
  const after = next.files;
  return {
    previous: Object.keys(before).length,
    added: Object.keys(after)
      .filter((path) => !Object.hasOwn(before, path))
      .sort(),
    removed: Object.keys(before)
      .filter((path) => !Object.hasOwn(after, path))
      .sort(),
    changed: Object.keys(after)
      .filter((path) => Object.hasOwn(before, path) && JSON.stringify(before[path]) !== JSON.stringify(after[path]))
      .sort(),
  };
}

export function isMassRemoval(diff: ManifestDiff): boolean {
  return diff.removed.length > diff.previous * MAX_REMOVED;
}

function section(title: string, paths: string[], limit: number): string[] {
  if (paths.length === 0) return [];
  const shown = paths.slice(0, limit).map((path) => `- \`/${path}\``);
  const rest = paths.length - shown.length;
  return ["", `**${title} (${paths.length})**`, "", ...shown, ...(rest > 0 ? [`- … and ${rest} more`] : [])];
}

/** The report for the job summary and the release notes; removed identifiers come first. */
export function formatDiff(diff: ManifestDiff, previousName: string): string {
  const { added, removed, changed } = diff;
  return [
    "### Files compared with production",
    "",
    `Against ${previousName}: ${added.length} added, ${changed.length} changed, ${removed.length} removed (of ${diff.previous}).`,
    ...section("Removed identifiers and sources", removed.filter(isIdentifier), 500),
    ...section(
      "Removed, other",
      removed.filter((path) => !isIdentifier(path)),
      50,
    ),
    ...section("Added", added, 50),
    ...section("Changed", changed, 50),
    "",
  ].join("\n");
}
