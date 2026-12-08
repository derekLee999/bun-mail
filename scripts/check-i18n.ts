/**
 * Checks the dictionaries against each other and against the keys the web
 * layer asks for:
 *
 * - every locale has the same keys (plural suffixes such as `_one` may be
 *   English-only, because Chinese has one plural form);
 * - every literal key passed to `t()`, `i18n.t()`, `<Trans i18nKey>` or stored
 *   in a `labelKey` / `label` table exists in every locale.
 *
 * Run with `bun run check:i18n`. It reads files only.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const LOCALES_DIR = join(ROOT, "shared", "i18n", "locales");
const WEB_SRC = join(ROOT, "web", "src");
const PLURAL_SUFFIXES = ["zero", "one", "two", "few", "many", "other"];

type Tree = Record<string, unknown>;

const locales = readdirSync(LOCALES_DIR).sort();
const areas = readdirSync(join(LOCALES_DIR, locales[0]!)).map((file) => file.replace(/\.json$/, ""));

function readArea(locale: string, area: string): Tree {
  try {
    return JSON.parse(readFileSync(join(LOCALES_DIR, locale, `${area}.json`), "utf8")) as Tree;
  } catch {
    return {};
  }
}

function flatten(node: unknown, prefix: string, out: Map<string, string>): void {
  if (typeof node === "string") {
    out.set(prefix.replace(/\.$/, ""), node);
    return;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) flatten(value, `${prefix}${key}.`, out);
  }
}

function hasKey(tree: Tree, key: string): boolean {
  const parts = key.split(".");
  let node: unknown = tree;
  for (let index = 0; index < parts.length; index += 1) {
    if (!node || typeof node !== "object") return false;
    const record = node as Tree;
    const part = parts[index]!;
    if (part in record) {
      node = record[part];
      continue;
    }
    // i18next appends a plural suffix to the last segment.
    return (
      index === parts.length - 1 &&
      PLURAL_SUFFIXES.some((suffix) => `${part}_${suffix}` in record)
    );
  }
  return typeof node === "string" || (node !== null && typeof node === "object");
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry.name)) files.push(path);
  }
  return files;
}

const problems: string[] = [];

// ---- parity between locales
const flattened = new Map<string, Map<string, string>>();
for (const locale of locales) {
  const all = new Map<string, string>();
  for (const area of areas) {
    const content = readArea(locale, area);
    flatten(content[area] ?? content, `${area}.`, all);
  }
  flattened.set(locale, all);
}
const base = flattened.get(locales[0]!)!;
const baseIsEnglish = locales[0] === "en";
for (const locale of locales.slice(1)) {
  const other = flattened.get(locale)!;
  for (const key of base.keys()) {
    // A plural form English does not use is allowed to be missing elsewhere.
    if (baseIsEnglish && PLURAL_SUFFIXES.some((suffix) => key.endsWith(`_${suffix}`))) continue;
    if (!other.has(key)) problems.push(`${locale} is missing ${key}`);
  }
  for (const key of other.keys()) {
    if (baseIsEnglish && PLURAL_SUFFIXES.some((suffix) => key.endsWith(`_${suffix}`))) continue;
    if (!base.has(key)) problems.push(`${locales[0]} is missing ${key}`);
  }
}

// ---- keys the web layer asks for
const patterns = [
  /(?:\bt|\bi18n\.t|fixedT\([^)]*\))\(\s*"([a-z][A-Za-z0-9_.]+)"/g,
  /i18nKey="([a-z][A-Za-z0-9_.]+)"/g,
  /(?:labelKey|descriptionKey|label):\s*"([a-z][A-Za-z0-9_.]+)"/g,
];
const used = new Map<string, Set<string>>();
for (const file of sourceFiles(WEB_SRC)) {
  const text = readFileSync(file, "utf8");
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const key = match[1]!;
      if (!used.has(key)) used.set(key, new Set());
      used.get(key)!.add(file.replace(`${ROOT}/`, ""));
    }
  }
}
for (const [key, files] of [...used].sort()) {
  for (const locale of locales) {
    const tree: Tree = {};
    for (const area of areas) {
      const content = readArea(locale, area);
      tree[area] = content[area] ?? content;
    }
    if (!hasKey(tree, key)) {
      problems.push(`${locale} has no key ${key} (used in ${[...files].join(", ")})`);
    }
  }
}

const counts = locales
  .map((locale) => `${locale} ${flattened.get(locale)!.size}`)
  .join(", ");
console.log(`locales: ${counts}; literal keys used in web/src: ${used.size}`);
if (problems.length) {
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(`${problems.length} problem(s)`);
  process.exit(1);
}
console.log("ok");
