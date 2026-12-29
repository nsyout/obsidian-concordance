import type { ConcordanceSettings } from "./settings";
import type { LinkStats } from "./types";

export interface WikilinkEntry {
  target: string;
  subpath: string;
  alias: string | null;
}

export interface IndexBlockConfig {
  mode: "prefix" | "folder" | "tag" | "property";
  folder: string | null;
  includeSubfolders: boolean;
  linkStyle: "auto" | "name" | "path";
  property: string | null;
  sort: "name" | "path";
  startMarker: string;
  tag: string | null;
  value: string | null;
}

export type BlockInspection =
  | {
      status: "found";
      startIndex: number;
      endIndex: number;
      blockEndIndex: number;
      existingBlock: string;
      config: IndexBlockConfig;
    }
  | { status: "missing-block" }
  | { status: "malformed-block"; existingBlock: string | null; error: string };

export function buildGeneratedBlock(
  linkTargets: string[],
  settings: ConcordanceSettings,
  startMarker = settings.startMarker,
  preserved: ReadonlyMap<string, WikilinkEntry> = new Map(),
): string {
  const links = linkTargets.map((target) => {
    const kept = preserved.get(target);
    const alias = kept?.alias == null ? "" : `|${kept.alias}`;
    return `- [[${target}${kept?.subpath ?? ""}${alias}]]`;
  });

  if (links.length === 0) {
    return `${startMarker}\n${settings.endMarker}`;
  }

  return `${startMarker}\n${links.join("\n")}\n${settings.endMarker}`;
}

export function inspectGeneratedBlock(
  content: string,
  settings: ConcordanceSettings,
): BlockInspection {
  // Search a copy with code blanked out, so a note that shows the markers in a
  // code fence or inline code is not mistaken for an index and rewritten. The
  // copy keeps every offset, so indexes found in it apply to the original.
  const searchable = maskCode(content);
  const startMarkers = findStartMarkers(searchable, settings.startMarker);
  const endMarkers = findEndMarkers(searchable, settings.endMarker);

  if (startMarkers.length === 0 && endMarkers.length === 0) {
    return { status: "missing-block" };
  }

  if (startMarkers.length !== 1 || endMarkers.length !== 1) {
    return {
      status: "malformed-block",
      existingBlock: null,
      error: "Concordance start and end markers must appear exactly once each.",
    };
  }

  const startMarker = startMarkers[0];
  const endMarker = endMarkers[0];
  const endIndex = endMarker.index;
  const blockEndIndex = endIndex + endMarker.length;

  if (startMarker.index > endIndex) {
    return {
      status: "malformed-block",
      existingBlock: content.slice(endIndex, blockEndIndex),
      error: "Concordance end marker appears before the start marker.",
    };
  }

  return {
    status: "found",
    startIndex: startMarker.index,
    endIndex,
    blockEndIndex,
    existingBlock: content.slice(startMarker.index, blockEndIndex),
    config: parseBlockConfig(startMarker.text, startMarker.attributes),
  };
}

export function replaceGeneratedBlock(
  content: string,
  generatedBlock: string,
  addMissingBlock: boolean,
  settings: ConcordanceSettings,
):
  | { status: "found"; nextContent: string; existingBlock: string }
  | { status: "missing-block"; existingBlock: null }
  | { status: "malformed-block"; existingBlock: string | null; error: string } {
  const inspection = inspectGeneratedBlock(content, settings);
  // Blocks are built with \n. Match the note so a CRLF note stays CRLF.
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const block = eol === "\n" ? generatedBlock : generatedBlock.replace(/\r?\n/g, eol);

  if (inspection.status === "missing-block") {
    if (!addMissingBlock) {
      return { status: "missing-block", existingBlock: null };
    }

    const separator = content.endsWith("\n") ? eol : `${eol}${eol}`;
    const heading = settings.autoIndexHeading.trim();
    const insertedBlock = heading.length > 0 ? `## ${heading}${eol}${block}` : block;

    return {
      status: "found",
      nextContent: `${content}${separator}${insertedBlock}${eol}`,
      existingBlock: "",
    };
  }

  if (inspection.status === "malformed-block") {
    return {
      status: "malformed-block",
      existingBlock: inspection.existingBlock,
      error: inspection.error,
    };
  }

  return {
    status: "found",
    nextContent: `${content.slice(0, inspection.startIndex)}${block}${content.slice(inspection.blockEndIndex)}`,
    existingBlock: inspection.existingBlock,
  };
}

export function countOccurrences(content: string, search: string): number {
  let count = 0;
  let index = content.indexOf(search);

  while (index !== -1) {
    count += 1;
    index = content.indexOf(search, index + search.length);
  }

  return count;
}

export function extractWikilinkEntries(content: string): WikilinkEntry[] {
  const entries: WikilinkEntry[] = [];
  const linkPattern = /^-\s+\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]/gm;
  let match = linkPattern.exec(content);

  while (match) {
    const target = match[1]?.trim();

    if (target) {
      entries.push({ target, subpath: match[2] ?? "", alias: match[3] ?? null });
    }

    match = linkPattern.exec(content);
  }

  return entries;
}

export function extractWikilinkTargets(content: string): string[] {
  return extractWikilinkEntries(content).map((entry) => entry.target);
}

/**
 * Aliases and subpaths are hand-added by users inside the generated block.
 * Carry them across regeneration so rewriting the block does not discard them.
 *
 * `relinks` maps a new link target to the old target text that opened the same
 * note, for when the link text changed (say `Notes` became `X/Notes` because a
 * second note named Notes appeared). The alias and subpath follow the note, as
 * they do when Obsidian itself rewrites a link on rename.
 */
export function collectPreservedLinkParts(
  existingBlock: string | null,
  relinks: ReadonlyMap<string, string> = new Map(),
): Map<string, WikilinkEntry> {
  const preserved = new Map<string, WikilinkEntry>();

  if (!existingBlock) {
    return preserved;
  }

  for (const entry of extractWikilinkEntries(existingBlock)) {
    if ((entry.alias !== null || entry.subpath !== "") && !preserved.has(entry.target)) {
      preserved.set(entry.target, entry);
    }
  }

  for (const [newTarget, oldTarget] of relinks) {
    const kept = preserved.get(oldTarget);
    if (kept && !preserved.has(newTarget)) {
      preserved.set(newTarget, { ...kept, target: newTarget });
    }
  }

  return preserved;
}

/**
 * Compare old and new link targets. A target whose text changed but which
 * still opens the same note (per `relinks`, new target to old target) counts
 * as relinked, reported as "old → new", rather than as one removal and one
 * addition.
 */
export function getLinkStats(
  existingLinks: string[],
  generatedLinks: string[],
  relinks: ReadonlyMap<string, string> = new Map(),
): LinkStats {
  const existing = new Set(existingLinks);
  const generated = new Set(generatedLinks);
  const relinkedOld = new Set(relinks.values());

  return {
    added: generatedLinks.filter((link) => !existing.has(link) && !relinks.has(link)),
    removed: existingLinks.filter((link) => !generated.has(link) && !relinkedOld.has(link)),
    unchanged: generatedLinks.filter((link) => existing.has(link)),
    relinked: generatedLinks
      .filter((link) => !existing.has(link) && relinks.has(link))
      .map((link) => `${relinks.get(link)} → ${link}`),
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Split a marker that closes with `%%` into the text before that `%%`, or
 * return null for marker shapes that cannot be split, which then match
 * literally.
 */
function splitPercentMarker(configuredMarker: string): string | null {
  const trimmed = configuredMarker.trimEnd();

  if (!trimmed.endsWith("%%")) {
    return null;
  }

  const prefix = trimmed.slice(0, -2).trimEnd();
  return prefix.length === 0 ? null : prefix;
}

/** Whitespace in a marker matches any amount of whitespace, including none. */
function flexibleWhitespace(text: string): string {
  return escapeRegExp(text).replace(/\s+/g, "\\s*");
}

/**
 * Derive an attribute-aware pattern from any configured marker that closes with
 * `%%`, so custom markers accept attributes the same way the default one does.
 * The prefix must be followed by whitespace or the closing `%%`, so that
 * `%% concordance:startled %%` and an end marker such as `%% toc-end %%` do
 * not count as start markers.
 */
function buildStartMarkerPattern(configuredStartMarker: string): RegExp | null {
  const prefix = splitPercentMarker(configuredStartMarker);

  if (prefix === null) {
    return null;
  }

  return new RegExp(`${flexibleWhitespace(prefix)}(?=\\s|%%)(?<attributes>.*?)%%`, "g");
}

/** The end marker takes no attributes, but tolerates whitespace like the start. */
function buildEndMarkerPattern(configuredEndMarker: string): RegExp | null {
  const prefix = splitPercentMarker(configuredEndMarker);

  if (prefix === null) {
    return null;
  }

  return new RegExp(`${flexibleWhitespace(prefix)}\\s*%%`, "g");
}

/**
 * True when the configured start marker would also match the configured end
 * marker, which makes every block look like it has two start markers.
 */
export function startMarkerMatchesEndMarker(settings: ConcordanceSettings): boolean {
  return findStartMarkers(settings.endMarker, settings.startMarker).length > 0;
}

interface MarkerMatch {
  index: number;
  length: number;
  text: string;
  attributes: string;
}

function findPatternMatches(content: string, pattern: RegExp): MarkerMatch[] {
  const markers: MarkerMatch[] = [];
  let match = pattern.exec(content);

  while (match) {
    markers.push({
      index: match.index,
      length: match[0].length,
      text: match[0],
      attributes: match.groups?.attributes?.trim() ?? "",
    });
    match = pattern.exec(content);
  }

  return markers;
}

function findLiteralMatches(content: string, marker: string): MarkerMatch[] {
  const markers: MarkerMatch[] = [];
  let index = content.indexOf(marker);

  while (index !== -1) {
    markers.push({ index, length: marker.length, text: marker, attributes: "" });
    index = content.indexOf(marker, index + marker.length);
  }

  return markers;
}

function findStartMarkers(content: string, configuredStartMarker: string): MarkerMatch[] {
  const pattern = buildStartMarkerPattern(configuredStartMarker);
  return pattern
    ? findPatternMatches(content, pattern)
    : findLiteralMatches(content, configuredStartMarker);
}

function findEndMarkers(content: string, configuredEndMarker: string): MarkerMatch[] {
  const pattern = buildEndMarkerPattern(configuredEndMarker);
  return pattern
    ? findPatternMatches(content, pattern)
    : findLiteralMatches(content, configuredEndMarker);
}

/**
 * Return content with fenced code blocks and inline code replaced by spaces,
 * keeping its length and every line break, so offsets found in the result
 * point at the same characters in the original.
 */
export function maskCode(content: string): string {
  const lines = content.split("\n");
  let fence: { char: string; length: number } | null = null;

  const masked = lines.map((line) => {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line);

    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})\s*\r?$/.exec(line);
      if (closer && closer[1][0] === fence.char && closer[1].length >= fence.length) {
        fence = null;
      }
      return blank(line);
    }

    if (opener) {
      fence = { char: opener[1][0], length: opener[1].length };
      return blank(line);
    }

    // An inline code span closes on a backtick run of the same length.
    return line.replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, blank);
  });

  return masked.join("\n");
}

function blank(text: string): string {
  return text.replace(/[^\r]/g, " ");
}

function parseBlockConfig(startMarker: string, attributes: string): IndexBlockConfig {
  const parsed = parseAttributes(attributes);
  const mode = parseMode(parsed.get("mode"));

  return {
    mode,
    folder: parsed.get("folder") ?? null,
    includeSubfolders: parsed.get("includeSubfolders") === "true",
    linkStyle: parseLinkStyle(parsed.get("linkStyle")),
    property: parsed.get("property") ?? null,
    sort: parseSort(parsed.get("sort")),
    startMarker,
    tag: parsed.get("tag") ?? null,
    value: parsed.get("value") ?? null,
  };
}

function parseLinkStyle(linkStyle: string | undefined): IndexBlockConfig["linkStyle"] {
  if (linkStyle === "name" || linkStyle === "path") {
    return linkStyle;
  }

  return "auto";
}

function parseSort(sort: string | undefined): IndexBlockConfig["sort"] {
  if (sort === "name") {
    return "name";
  }

  return "path";
}

function parseMode(mode: string | undefined): IndexBlockConfig["mode"] {
  if (mode === "folder" || mode === "tag" || mode === "property") {
    return mode;
  }

  return "prefix";
}

function parseAttributes(attributes: string): Map<string, string> {
  const parsed = new Map<string, string>();
  const attributePattern = /([A-Za-z][A-Za-z0-9_-]*)="([^"]*)"/g;
  let match = attributePattern.exec(attributes);

  while (match) {
    const key = match[1];
    const value = match[2];

    if (key && value !== undefined) {
      parsed.set(key, value);
    }

    match = attributePattern.exec(attributes);
  }

  return parsed;
}
