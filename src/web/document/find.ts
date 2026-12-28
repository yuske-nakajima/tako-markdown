import type { FindStep } from "../../messages.js";
import { blockAt, firstIndex, visibleTexts } from "./locate.js";

const NAME = "tako-markdown-find";
const ACTIVE_NAME = "tako-markdown-find-active";
/** 印を付ける一致の数。 */
const MAX_MATCHES = 2000;

/** 続けて読める文字の区切り。文の途中の強調やリンクでは区切らない。 */
function blockOf(node: Text): Element | null {
  let at = node.parentElement;
  while (at && getComputedStyle(at).display.startsWith("inline"))
    at = at.parentElement;
  return at;
}

/** 文書の中の、見える文字の一致。空白は、続いていても改行でも 1 つとみなす。 */
export function findText(document: Document, query: string): Range[] {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const at: Array<{ node: Text; offset: number }> = [];
  let text = "";
  let block: Element | null = null;
  let endsWithSpace = false;
  for (const node of visibleTexts(document)) {
    const next = blockOf(node);
    if (next !== block && text !== "") {
      // 別の段落にまたがる一致を作らない
      text += "\n";
      at.push({ node, offset: 0 });
      endsWithSpace = true;
    }
    block = next;
    for (let offset = 0; offset < node.data.length; offset += 1) {
      const character = node.data[offset] as string;
      const isSpace = /\s/.test(character);
      if (isSpace && endsWithSpace) continue;
      endsWithSpace = isSpace;
      text += isSpace ? " " : character;
      at.push({ node, offset });
    }
  }
  const pattern = words
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(" ");
  const ranges: Range[] = [];
  for (const match of text.matchAll(new RegExp(pattern, "giu"))) {
    const start = at[match.index];
    const end = at[match.index + match[0].length - 1];
    if (!start || !end) continue;
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + 1);
    ranges.push(range);
    if (ranges.length >= MAX_MATCHES) break;
  }
  return ranges;
}

/**
 * 元の文の検索で選んだ一致が、描いた文書の何番目かを返す。
 * @param lines 選んだものまでの一致の、元の文での行。最後が選んだもの
 */
export function matchForLines(
  document: Document,
  matches: Range[],
  lines: number[],
): number {
  const block = blockAt(document, lines.at(-1) ?? 1);
  // HTML には行の印がないので、文書の先頭から数える
  const from = block
    ? firstIndex(
        matches,
        (match) =>
          match.compareBoundaryPoints(Range.START_TO_START, block.range) >= 0,
      )
    : 0;
  const before =
    lines.filter((line) => !block || line >= block.line).length - 1;
  // リンクの先など、描くと見えない文字の一致は数がずれる
  return Math.min(from + Math.max(0, before), matches.length - 1);
}

export interface Finder {
  find(query: string, to: FindStep): { current: number; total: number };
}

/** 文字を探して印を付け、選んだ一致まで動かす。 */
export function setUpFind(reveal: (range: Range) => void): Finder {
  const registry = globalThis.CSS?.highlights;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    ::highlight(${NAME}) { background-color: rgb(255 214 0 / 0.45); }
    ::highlight(${ACTIVE_NAME}) { background-color: #ff9632; color: #000; }
  `);
  document.adoptedStyleSheets.push(sheet);
  let last = "";
  let matches: Range[] = [];
  let current = -1;

  /** 読んでいる位置に、いちばん近い一致。 */
  const nearest = (): number => {
    let found = 0;
    let least = Number.POSITIVE_INFINITY;
    for (const [index, range] of matches.entries()) {
      const { top, bottom } = range.getBoundingClientRect();
      const distance = Math.abs((top + bottom - window.innerHeight) / 2);
      if (distance < least) [found, least] = [index, distance];
    }
    return found;
  };

  const choose = (to: FindStep): number => {
    if (matches.length === 0) return -1;
    if (to === "stay") return current >= 0 ? current : nearest();
    if (to === "next") return (current + 1) % matches.length;
    if (to === "previous")
      return (Math.max(current, 0) - 1 + matches.length) % matches.length;
    if (to === "first")
      return Math.max(
        0,
        matches.findIndex((range) => range.getBoundingClientRect().bottom > 0),
      );
    return matchForLines(document, matches, to.lines);
  };

  return {
    find(query, to) {
      const isStale = matches.some(({ collapsed }) => collapsed);
      if (query !== last || isStale || matches.length === 0) {
        last = query;
        matches = findText(document, query);
        // 描き直された文書では、読んでいた位置から続ける
        if (isStale) current = nearest();
        else if (to === "stay") current = -1;
      }
      current = choose(to);
      const chosen = matches[current];
      if (registry) {
        const active = new Highlight(...(chosen ? [chosen] : []));
        active.priority = 3;
        const rest = new Highlight(...matches);
        rest.priority = 2;
        registry.set(NAME, rest);
        registry.set(ACTIVE_NAME, active);
      }
      if (chosen && to !== "stay") reveal(chosen);
      return { current: current + 1, total: matches.length };
    },
  };
}
