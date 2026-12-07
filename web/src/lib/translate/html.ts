import { needsTranslation } from "./language.ts";
import { requestSegments } from "./transport.ts";
import type { TranslateTarget } from "@shared/translate";

/**
 * Translate the visible paragraphs of an email while keeping the original
 * inline markup:
 *
 *   paragraph HTML -> numbered placeholders (<a i=3>, <img i=4>) -> provider
 *   -> rebuild around the original elements.
 *
 * It works on a detached document and returns an HTML string, so React can
 * swap between the original and translated body without mutating live nodes.
 */

const INLINE_TAGS = new Set([
  "A", "ABBR", "B", "BDI", "BDO", "BIG", "BR", "CITE", "CODE", "DEL", "DFN",
  "EM", "FONT", "I", "IMG", "INS", "KBD", "LABEL", "MARK", "Q", "S", "SAMP",
  "SMALL", "SPAN", "STRIKE", "STRONG", "SUB", "SUP", "TIME", "TT", "U", "VAR",
  "WBR",
]);

const BLOCK_SELECTOR = [
  "address", "article", "aside", "blockquote", "center", "dd", "details",
  "dialog", "dir", "div", "dl", "dt", "fieldset", "figcaption", "figure",
  "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li",
  "main", "menu", "nav", "ol", "p", "pre", "section", "summary", "table",
  "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
].join(",");

const UNTRANSLATED_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "PRE", "TEXTAREA", "SVG", "MATH",
  "SELECT", "OBJECT", "VIDEO", "AUDIO", "CANVAS", "HEAD", "TITLE",
]);

const ATOMIC_TAGS = new Set([
  "IMG", "CODE", "KBD", "SAMP", "TT", "VAR", "WBR", "INPUT", "BUTTON", "SVG",
  "MATH", "VIDEO", "AUDIO", "CANVAS", "OBJECT",
]);

const LOOKS_LIKE_ADDRESS =
  /^\s*(?:(?:https?:\/\/|www\.)\S+|[^\s@]+@[^\s@]+\.[^\s@]+)\s*$/i;
const HAS_LETTER = /\p{L}/u;
const BATCH_SIZE = 40;

interface Paragraph {
  wrapper: HTMLElement;
  parts: Node[];
  html: string;
}

export interface TranslateHtmlResult {
  html: string;
  /** At least one batch failed; successful paragraphs are still translated. */
  failed: boolean;
  /** Number of paragraphs that were replaced with a translation. */
  translated: number;
}

interface TranslateRequestOptions {
  /** Injectable for tests; defaults to the local /api/translate endpoint. */
  translate?: (segments: readonly string[]) => Promise<string[]>;
}

export interface TranslateHtmlOptions extends TranslateRequestOptions {
  /**
   * Called after each finished batch with the document as translated so far,
   * so the reader can show finished paragraphs while later ones are still in
   * flight. Never called for a batch that failed or translated nothing.
   */
  onProgress?: (html: string, translated: number) => void;
}

export interface TranslateTextOptions extends TranslateRequestOptions {
  /** Called after each finished batch with the text as translated so far. */
  onProgress?: (text: string) => void;
}

function untranslated(node: Element): boolean {
  const style = (node.getAttribute("style") ?? "").replace(/\s+/g, "").toLowerCase();
  return (
    UNTRANSLATED_TAGS.has(node.tagName) ||
    node.getAttribute("translate") === "no" ||
    node.hasAttribute("hidden") ||
    style.includes("display:none") ||
    style.includes("visibility:hidden") ||
    node.classList.contains("notranslate") ||
    node.classList.contains("bunmail-tr")
  );
}

function isInline(node: Element): boolean {
  return INLINE_TAGS.has(node.tagName) && !node.querySelector(BLOCK_SELECTOR);
}

function isAtomic(node: Element): boolean {
  if (ATOMIC_TAGS.has(node.tagName) || untranslated(node)) return true;
  return node.tagName === "A" && LOOKS_LIKE_ADDRESS.test(node.textContent ?? "");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function isBlank(node: Node): boolean {
  return node.nodeType === 3 && !(node.nodeValue ?? "").trim();
}

function isBreak(node: Node): boolean {
  return node.nodeType === 1 && (node as Element).tagName === "BR";
}

/** Two consecutive <br>s end a paragraph; leading/trailing breaks are dropped. */
function splitRun(run: Node[]): Node[][] {
  const pieces: Node[][] = [];
  let piece: Node[] = [];

  for (let index = 0; index < run.length; index += 1) {
    const node = run[index];
    if (isBreak(node)) {
      let next = index + 1;
      while (next < run.length && isBlank(run[next])) next += 1;
      if (next < run.length && isBreak(run[next])) {
        pieces.push(piece);
        piece = [];
        index = next;
        continue;
      }
    }
    piece.push(node);
  }
  pieces.push(piece);

  return pieces
    .map((nodes) => {
      while (nodes.length && (isBreak(nodes[0]) || isBlank(nodes[0]))) nodes.shift();
      while (nodes.length && (isBreak(nodes[nodes.length - 1]) || isBlank(nodes[nodes.length - 1]))) {
        nodes.pop();
      }
      return nodes;
    })
    .filter((nodes) => nodes.length > 0);
}

function serializeNodes(nodes: readonly Node[], parts: Node[]): string {
  let html = "";
  for (const node of nodes) {
    if (node.nodeType === 3) {
      html += escapeHtml(node.nodeValue ?? "");
      continue;
    }
    if (node.nodeType !== 1) continue;

    const element = node as Element;
    if (element.tagName === "BR") {
      parts.push(element);
      html += `<br i=${parts.length - 1}>`;
      continue;
    }
    if (isAtomic(element)) {
      parts.push(element);
      html += ` <img i=${parts.length - 1}> `;
      continue;
    }

    parts.push(element);
    const index = parts.length - 1;
    const tag =
      element.tagName === "A"
        ? "a"
        : element.tagName === "B" || element.tagName === "STRONG"
          ? "b"
          : element.tagName === "I" || element.tagName === "EM"
            ? "i"
            : "span";
    html += `<${tag} i=${index}>${serializeNodes(Array.from(element.childNodes), parts)}</${tag}>`;
  }
  return html;
}

function addParagraph(
  doc: Document,
  nodes: Node[],
  records: Paragraph[],
  target: TranslateTarget,
): void {
  // Atomic elements keep their text (a URL link, an image); they must not
  // make an otherwise wordless paragraph look translatable.
  const plain = nodes
    .map((node) =>
      node.nodeType === 1 && isAtomic(node as Element) ? "" : (node.textContent ?? ""),
    )
    .join("");
  if (!HAS_LETTER.test(plain) || !needsTranslation(plain, target, 1)) return;

  const parts: Node[] = [];
  const html = serializeNodes(nodes, parts).replace(/\s+/g, " ").trim();
  if (!html) return;

  const wrapper = doc.createElement("font");
  wrapper.className = "bunmail-tr";
  const parent = nodes[0]?.parentNode;
  if (!parent) return;
  parent.insertBefore(wrapper, nodes[0]);
  wrapper.append(...nodes);
  records.push({ wrapper, parts, html });
}

function collectParagraphs(doc: Document, target: TranslateTarget): Paragraph[] {
  const records: Paragraph[] = [];

  const visit = (element: Element) => {
    let run: Node[] = [];
    const flush = () => {
      if (!run.length) return;
      for (const piece of splitRun(run)) addParagraph(doc, piece, records, target);
      run = [];
    };

    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 3) {
        run.push(child);
        continue;
      }
      if (child.nodeType !== 1) continue;

      const node = child as Element;
      if (isInline(node)) {
        run.push(node);
        continue;
      }
      flush();
      if (!isAtomic(node) && !untranslated(node)) visit(node);
    }
    flush();
  };

  const body = doc.body;
  if (body && !untranslated(body)) visit(body);
  return records;
}

function rebuild(doc: Document, html: string, parts: readonly Node[]): DocumentFragment {
  const container = doc.createElement("div");
  container.innerHTML = html;
  const fragment = doc.createDocumentFragment();
  const used = new Set<number>();

  const build = (source: Node, into: Node) => {
    for (const child of Array.from(source.childNodes)) {
      if (child.nodeType === 3) {
        into.appendChild(doc.createTextNode(child.nodeValue ?? ""));
        continue;
      }
      if (child.nodeType !== 1) continue;

      const element = child as Element;
      const rawIndex = element.getAttribute("i");
      const index = rawIndex === null ? NaN : Number(rawIndex);
      const part = Number.isInteger(index) ? parts[index] : undefined;

      if (!part || part.nodeType !== 1) {
        if (element.tagName === "BR") into.appendChild(doc.createElement("br"));
        else build(element, into);
        continue;
      }

      const original = part as Element;
      if (original.tagName === "BR" || isAtomic(original)) {
        if (used.has(index)) continue;
        used.add(index);
        into.appendChild(original.cloneNode(true));
        continue;
      }

      used.add(index);
      const copy = original.cloneNode(false) as Element;
      build(element, copy);
      into.appendChild(copy);
    }
  };

  build(container, fragment);

  // If the provider dropped an image or another atomic element, keep it
  // after the words rather than losing the content entirely.
  parts.forEach((part, index) => {
    if (used.has(index) || part.nodeType !== 1) return;
    const element = part as Element;
    if (element.tagName !== "BR" && isAtomic(element) && !(element.textContent ?? "").trim()) {
      fragment.appendChild(element.cloneNode(true));
    }
  });

  return fragment;
}

/** Drops the wrapper, leaving its children where the wrapper stood. */
function unwrap(record: Paragraph): void {
  const parent = record.wrapper.parentNode;
  if (!parent) return;
  while (record.wrapper.firstChild) {
    parent.insertBefore(record.wrapper.firstChild, record.wrapper);
  }
  parent.removeChild(record.wrapper);
}

/**
 * Rebuilds the paragraphs in [start, end) from their translations. Each one is
 * unwrapped as soon as it is replaced, so a document serialized midway only
 * carries wrappers around paragraphs that are still waiting for their batch.
 */
function applyBatch(
  doc: Document,
  records: readonly Paragraph[],
  translations: ReadonlyArray<string | undefined>,
  start: number,
  end: number,
): number {
  let applied = 0;
  for (let index = start; index < end; index += 1) {
    const record = records[index];
    const translation = translations[index];
    if (!record || translation === undefined || !translation.trim()) continue;
    const fragment = rebuild(doc, translation, record.parts);
    while (record.wrapper.firstChild) record.wrapper.removeChild(record.wrapper.firstChild);
    record.wrapper.appendChild(fragment);
    unwrap(record);
    applied += 1;
  }
  return applied;
}

export async function translateHtml(
  html: string,
  target: TranslateTarget,
  options: TranslateHtmlOptions = {},
): Promise<TranslateHtmlResult> {
  if (!html.trim()) return { html, failed: false, translated: 0 };
  if (typeof DOMParser === "undefined") return { html, failed: true, translated: 0 };

  // Wrap the fragment in a full document: browsers accept either form, but
  // some test DOMs only create a <body> for a complete document.
  const doc = new DOMParser().parseFromString(
    `<!doctype html><html><body>${html}</body></html>`,
    "text/html",
  );
  const records = collectParagraphs(doc, target);
  if (records.length === 0) return { html, failed: false, translated: 0 };

  const translate =
    options.translate ?? ((segments: readonly string[]) => requestSegments(segments, target, "html"));
  const translations = new Array<string | undefined>(records.length);
  let failed = false;
  let applied = 0;

  for (let start = 0; start < records.length; start += BATCH_SIZE) {
    const slice = records.slice(start, start + BATCH_SIZE);
    let received = false;
    try {
      const result = await translate(slice.map((record) => record.html));
      if (result.length !== slice.length) throw new Error("translation count mismatch");
      result.forEach((text, index) => {
        translations[start + index] = text;
      });
      received = true;
    } catch {
      failed = true;
    }
    if (!received) continue;

    const batchApplied = applyBatch(doc, records, translations, start, start + slice.length);
    applied += batchApplied;
    if (batchApplied > 0) options.onProgress?.(doc.body.innerHTML, applied);
  }

  // Paragraphs whose batch never arrived keep their original nodes; they only
  // need the wrapper they were collected into removed.
  for (const record of records) unwrap(record);

  if (applied === 0) return { html, failed: failed || records.length > 0, translated: 0 };
  return { html: doc.body.innerHTML, failed, translated: applied };
}

export interface TranslateTextResult {
  text: string;
  failed: boolean;
}

/** Translate a plain-text body, keeping blank-line paragraph separators. */
export async function translatePlainText(
  text: string,
  target: TranslateTarget,
  options: TranslateTextOptions = {},
): Promise<TranslateTextResult> {
  if (!text.trim()) return { text, failed: false };
  const chunks = text.split(/(\r?\n{2,})/);
  const indexes: number[] = [];
  const segments: string[] = [];

  chunks.forEach((chunk, index) => {
    if (!chunk.trim() || !HAS_LETTER.test(chunk)) return;
    if (!needsTranslation(chunk, target, 1)) return;
    indexes.push(index);
    segments.push(chunk);
  });
  if (segments.length === 0) return { text, failed: false };

  const translate =
    options.translate ?? ((items: readonly string[]) => requestSegments(items, target, "text"));
  const output = [...chunks];
  let failed = false;

  for (let start = 0; start < segments.length; start += BATCH_SIZE) {
    const slice = segments.slice(start, start + BATCH_SIZE);
    try {
      const result = await translate(slice);
      if (result.length !== slice.length) throw new Error("translation count mismatch");
      result.forEach((translated, offset) => {
        output[indexes[start + offset]] = translated;
      });
      options.onProgress?.(output.join(""));
    } catch {
      failed = true;
    }
  }

  return { text: output.join(""), failed };
}