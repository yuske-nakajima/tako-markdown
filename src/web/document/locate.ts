import {
  type Anchor,
  anchorAt,
  locateAnchor,
  MAX_ANCHOR_LENGTH,
} from "../../anchor.js";
import { compactText, locatePassage, type Passage } from "../../passage.js";
import type { Place } from "../../place.js";
import { SELECTED_LIMITS, type Selected } from "../../quote.js";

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

/** 本文のテキストノードを順に返す。スクリプトや隠した要素など、読む人に見えないものは除く。 */
export function* visibleTexts(document: Document): Generator<Text> {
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
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    yield node as Text;
}

function indexText(document: Document): TextIndex {
  const at: TextIndex["at"] = [];
  let text = "";
  for (const node of visibleTexts(document)) {
    const { data } = node;
    for (let offset = 0; offset < data.length; offset += 1) {
      const character = data[offset] as string;
      if (/\s/.test(character)) continue;
      at.push({ node, offset });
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

/** 元の文の行を含む、描いたもののうち最も後ろで始まるもの。行の印のない文書では null。 */
export function blockAt(
  document: Document,
  line: number,
): { line: number; range: Range } | null {
  const lined = linedParts(document);
  const block = lined.findLast((part) => part.line <= line) ?? lined[0];
  return block ? { line: block.line, range: rangeOf(block) } : null;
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
  return found && passageRange(document, at, found);
}

function passageRange(
  document: Document,
  at: TextIndex["at"],
  passage: Passage,
): Range | null {
  const start = at[passage.start];
  const end = at[passage.end - 1];
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return range;
}

/** コメントした文章を探す。見つからないものは null。 */
export function locateAnchors(
  document: Document,
  anchors: Anchor[],
): Array<Range | null> {
  if (anchors.length === 0) return [];
  const { text, at } = indexText(document);
  return anchors.map((anchor) => {
    const found = locateAnchor(text, anchor);
    return found && passageRange(document, at, found);
  });
}

/** 範囲に入る文字の、at の中での番号。end は含まない。文字を含まなければ null。 */
function charactersIn(at: TextIndex["at"], range: Range): Passage | null {
  const start = firstIndex(
    at,
    ({ node, offset }) => range.comparePoint(node, offset) >= 0,
  );
  const end = firstIndex(
    at,
    // 範囲の終わりは、その文字の手前を指す
    ({ node, offset }) =>
      range.comparePoint(node, offset) > 0 ||
      (node === range.endContainer && offset >= range.endOffset),
  );
  return end > start ? { start, end } : null;
}

/** 選んだ範囲の文章を、前後の文と一緒に覚える。文字を含まなければ null。 */
export function anchorOfRange(document: Document, range: Range): Anchor | null {
  const { text, at } = indexText(document);
  const characters = charactersIn(at, range);
  if (!characters) return null;
  const { start, end } = characters;
  const passage = { start, end: Math.min(end, start + MAX_ANCHOR_LENGTH) };
  const selected = passageRange(document, at, passage)?.toString() ?? "";
  // 間にスクリプトなどの見えない文字が入ると、引用が長くなる
  return selected.length <= MAX_ANCHOR_LENGTH &&
    compactText(selected) === text.slice(passage.start, passage.end)
    ? anchorAt(text, passage, selected)
    : anchorAt(text, passage);
}

/** 範囲の文字とコメントに入る、改行の数。 */
function lineBreaksIn(range: Range): number {
  const walker = range.startContainer.ownerDocument?.createTreeWalker(
    range.cloneContents(),
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT,
  );
  let count = 0;
  while (walker?.nextNode())
    count += (walker.currentNode.nodeValue ?? "").split("\n").length - 1;
  return count;
}

/** 選んだ範囲の、元の文の行と見出し。文字を含まなければ null。 */
export function placeOfRange(
  document: Document,
  range: Range,
): Omit<Selected, "text"> | null {
  const { at } = indexText(document);
  const characters = charactersIn(at, range);
  const first = characters && at[characters.start];
  const last = characters && at[characters.end - 1];
  if (!first || !last) return null;
  const lined = document.querySelector("article[data-lines]")
    ? linedParts(document)
    : [];
  const lineOf = ({ node, offset }: TextIndex["at"][number]) => {
    const part = lined.findLast(
      (item) => rangeOf(item).comparePoint(node, offset) === 0,
    );
    // 表の行や図の中の改行は、元の文の改行ではない
    const element = part && "element" in part ? part.element : null;
    if (
      !part ||
      element?.matches(":not(p, li, h1, h2, h3, h4, h5, h6, pre:not(.diagram))")
    )
      return part?.line;
    const before = rangeOf(part);
    before.setEnd(node, offset);
    return (
      part.line +
      (element?.matches("[data-fenced]") ? 1 : 0) +
      lineBreaksIn(before)
    );
  };
  const start = lineOf(first);
  const end = lineOf(last);
  const above: Array<{ level: number; text: string }> = [];
  for (const heading of document.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    if (rangeAround(heading).comparePoint(first.node, first.offset) < 0) break;
    const text = (heading.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text || !isRendered(heading)) continue;
    const level = Number(heading.tagName.slice(1));
    while ((above.at(-1)?.level ?? 0) >= level) above.pop();
    above.push({ level, text: text.slice(0, SELECTED_LIMITS.heading) });
  }
  return {
    lines:
      start === undefined || end === undefined
        ? null
        : { start, end: Math.max(start, end) },
    headings: above.map((heading) => heading.text),
  };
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
