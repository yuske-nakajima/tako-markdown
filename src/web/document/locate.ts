import { compactText, locatePassage } from "../../passage.js";
import type { Place } from "../../place.js";

const SKIPPED = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);

const isDisplayed = (element: Element) =>
  getComputedStyle(element).display !== "none";

/** 描かれている要素か。閉じた折りたたみの中は、開けば見えるので描かれているものとして扱う。 */
function isRendered(element: Element): boolean {
  for (let at: Element | null = element; at; at = at.parentElement)
    if (!isDisplayed(at)) return false;
  return true;
}

interface TextIndex {
  /** 空白を除いた、見える文字。 */
  text: string;
  /** text の文字ごとの、元のテキストノードと位置。 */
  at: Array<{ node: Text; offset: number }>;
}

/** 本文の文字を集める。スクリプトや隠した要素など、読む人に見えないものは除く。 */
function indexText(document: Document): TextIndex {
  const at: TextIndex["at"] = [];
  let text = "";
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => {
      if (node.nodeType === Node.TEXT_NODE)
        return node.parentElement &&
          getComputedStyle(node.parentElement).visibility === "hidden"
          ? NodeFilter.FILTER_SKIP
          : NodeFilter.FILTER_ACCEPT;
      const element = node as HTMLElement;
      // SVG の中の要素の名前は小文字で返る
      return SKIPPED.has(element.tagName.toUpperCase()) ||
        element.dataset?.takoHighlight !== undefined ||
        element.dataset?.takoUi !== undefined ||
        !isDisplayed(element)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_SKIP;
    },
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const { data } = node as Text;
    for (let offset = 0; offset < data.length; offset += 1) {
      const character = data[offset] as string;
      if (/\s/.test(character)) continue;
      at.push({ node: node as Text, offset });
      text += character;
    }
  }
  return { text, at };
}

function rangeAround(element: Element): Range {
  const range = element.ownerDocument.createRange();
  range.setStartBefore(element);
  range.setEndAfter(element);
  return range;
}

/** 元の文の行と、そこから描いたもの。before の後ろから after の前までか、要素そのもの。 */
type Lined = { line: number } & (
  | { element: Element }
  | { before: Comment; after: Comment | null }
);

/** 元の文の行ごとに描いたものを、文書に出てくる順に返す。 */
function linedParts(document: Document): Lined[] {
  const lined: Lined[] = [];
  const opened = new Map<number, { after: Comment | null }>();
  const rows = new Map<Element, number>();
  const walker = document.createTreeWalker(
    document.querySelector("article") ?? document.body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT,
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Comment) {
      // 書かれた HTML は、前後のコメントで行がわかる
      const mark = /^(\/?)line:(\d+)$/.exec(node.data);
      if (!mark) continue;
      const line = Number(mark[2]);
      if (mark[1] === "") {
        const part = { line, before: node, after: null };
        opened.set(line, part);
        lined.push(part);
      } else {
        const part = opened.get(line);
        if (part) part.after = node;
      }
      continue;
    }
    const element = node as Element;
    const own = element.getAttribute("data-line");
    if (own !== null) lined.push({ element, line: Number(own) });
    else if (element.tagName === "TR") {
      // 表の行には印がないので、表の先頭の行から数える
      const table = element.closest("table[data-line]");
      if (!table) continue;
      const row = rows.get(table) ?? 0;
      rows.set(table, row + 1);
      // 見出しの行の次には、区切りの行がある
      const line =
        Number(table.getAttribute("data-line")) + row + (row > 0 ? 1 : 0);
      lined.push({ element, line });
    }
  }
  return lined;
}

function rangeOf(part: Lined): Range {
  if ("element" in part) return rangeAround(part.element);
  const range = part.before.ownerDocument.createRange();
  range.setStartAfter(part.before);
  if (part.after) range.setEndBefore(part.after);
  return range;
}

function locateLines(
  document: Document,
  { start, end }: { start: number; end: number },
): Range | null {
  const article = document.querySelector<HTMLElement>("article[data-lines]");
  if (!article || start > Number(article.dataset.lines)) return null;
  const lined = linedParts(document);
  const first = lined.findLast(({ line }) => line <= start) ?? lined[0];
  const last = lined.findLast(({ line }) => line <= end) ?? first;
  if (!first || !last) return null;
  const range = rangeOf(first);
  const until = rangeOf(last);
  // 終わりの行が、始まりの行の要素の中にあることがある
  if (range.compareBoundaryPoints(Range.END_TO_END, until) < 0)
    range.setEnd(until.endContainer, until.endOffset);
  return range;
}

function locateHeading(document: Document, names: string[]): Element | null {
  const headings = [
    ...document.querySelectorAll("h1, h2, h3, h4, h5, h6"),
  ].filter(isRendered);
  for (const name of names) {
    const wanted = compactText(name).toLowerCase();
    const found = headings.find(
      (heading) =>
        compactText(heading.textContent ?? "").toLowerCase() === wanted,
    );
    if (found) return found;
  }
  return null;
}

/** 範囲と点の前後を比べる処理は遅いので、文書の順に並ぶことを使って、条件を満たす最初の番号を二分探索する。 */
export function firstIndex<T>(
  items: readonly T[],
  matches: (item: T) => boolean,
): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (matches(items[middle] as T)) high = middle;
    else low = middle + 1;
  }
  return low;
}

function locateQuote(
  document: Document,
  quotes: string[],
  after: Range | null,
): Range | null {
  const { text, at } = indexText(document);
  const found = locatePassage(
    text,
    quotes,
    after
      ? firstIndex(
          at,
          ({ node, offset }) => after.comparePoint(node, offset) >= 0,
        )
      : 0,
  );
  const start = found && at[found.start];
  const end = found && at[found.end - 1];
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return range;
}

/** HTML の文書では、ファイルから写したタグや文字参照を含む文も、描いたあとの文にして候補に足す。 */
function withPlainText(document: Document, texts: string[]): string[] {
  if (document.querySelector("article[data-lines]")) return texts;
  const plain = texts.map(
    (text) =>
      new DOMParser().parseFromString(text, "text/html").body.textContent ?? "",
  );
  return [...new Set([...texts, ...plain])];
}

/**
 * 文書の中の場所を探す。引用は、見出しか行も渡されていれば、そこから後ろを先に探す。
 * @returns 見つからなければ null
 */
export function locate(document: Document, place: Place): Range | null {
  if (place.fragment !== undefined) {
    const element = document.getElementById(place.fragment);
    return element && rangeAround(element);
  }
  const heading =
    place.heading &&
    locateHeading(document, withPlainText(document, place.heading));
  if (place.heading && !heading) return null;
  const lines = place.line && locateLines(document, place.line);
  if (place.line && !lines) return null;
  const near = lines ?? (heading ? rangeAround(heading) : null);
  if (place.quote)
    return locateQuote(document, withPlainText(document, place.quote), near);
  if (near) return near;
  const first = (document.querySelector("article") ?? document.body)
    .firstElementChild;
  return first && rangeAround(first);
}
