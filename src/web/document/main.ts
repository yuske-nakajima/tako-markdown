import {
  type PointingStyle,
  showTakoHighlight,
  type ThemeName,
} from "@yuske-nakajima/tako-plugin-kit";
import type { FromDocument, ToDocument } from "../../messages.js";
import type { Place } from "../../place.js";
import { isFindKey } from "../find-key.js";
import { messages } from "../language.js";
import { hasSize, watchVisible } from "../visible.js";
import { setUpCode } from "./code.js";
import { setUpComments } from "./comments.js";
import { setUpDiagrams } from "./diagrams.js";
import { setUpFind } from "./find.js";
import { setUpImages } from "./images.js";
import { firstIndex, locate } from "./locate.js";
import { setUpTasks } from "./tasks.js";
import { setUpToc } from "./toc.js";
import "./style.css";

const HIGHLIGHT_MS = 4000;
const HIGHLIGHT_NAME = "tako-markdown";
/** 図と画像がそろわなくても、この時間で表示する。 */
const LAYOUT_WAIT_MS = 2500;

// 枠はオリジンを持たず、ペインのオリジンはポートで変わるので、送り先を絞れない
const send = (message: FromDocument) => window.parent.postMessage(message, "*");

/** 箱からはみ出していれば、箱に収めるために動かす量。収まらない長さなら先頭に合わせる。 */
function overflow(
  start: number,
  end: number,
  boxStart: number,
  boxEnd: number,
): number {
  if (start >= boxStart && end <= boxEnd) return 0;
  const room = boxEnd - boxStart - (end - start);
  return start - boxStart - Math.max(0, room / 2);
}

/** 折りたたみを開き、範囲が見えるところまで、範囲を含む箱と画面を動かす。 */
function reveal(range: Range): void {
  const container = range.startContainer;
  const node = container.childNodes[range.startOffset];
  const element =
    node instanceof Element
      ? node
      : container instanceof Element
        ? container
        : container.parentElement;
  for (
    let details = element?.closest("details");
    details;
    details = details.parentElement?.closest("details")
  )
    details.open = true;
  for (
    let box = element;
    box && box !== document.scrollingElement;
    box = box.parentElement
  ) {
    if (
      box.scrollWidth <= box.clientWidth &&
      box.scrollHeight <= box.clientHeight
    )
      continue;
    const rect = range.getBoundingClientRect();
    const outer = box.getBoundingClientRect();
    // overflow が visible の箱は、動かしても何も起きない
    box.scrollBy({
      left: overflow(rect.left, rect.right, outer.left, outer.right),
      top: overflow(rect.top, rect.bottom, outer.top, outer.bottom),
      behavior: "instant",
    });
  }
  const rect = range.getBoundingClientRect();
  window.scrollBy({
    left: overflow(rect.left, rect.right, 0, window.innerWidth),
    top: overflow(rect.top, rect.bottom, 0, window.innerHeight),
    behavior: "instant",
  });
}

let clearHighlight = () => {};

function highlight(
  range: Range,
  options: {
    style: PointingStyle;
    message: string | null;
    reducedMotion: boolean;
  },
): void {
  clearHighlight();
  // kit は要素を受け取るが、使うのは位置とスクロールだけなので、範囲を要素の代わりに渡せる
  const target = {
    getBoundingClientRect: () => range.getBoundingClientRect(),
    scrollIntoView: () => reveal(range),
  } as unknown as Element;
  const removeRing = showTakoHighlight(target, {
    ...options,
    duration: HIGHLIGHT_MS,
  });
  // CSS Custom Highlight API のないブラウザーでは、枠だけを出す
  const registry = globalThis.CSS?.highlights;
  registry?.set(HIGHLIGHT_NAME, new Highlight(range));
  const timer = setTimeout(() => clearHighlight(), HIGHLIGHT_MS);
  clearHighlight = () => {
    clearTimeout(timer);
    removeRing();
    registry?.delete(HIGHLIGHT_NAME);
    clearHighlight = () => {};
  };
}

function installHighlightStyle(): void {
  // style 要素だと、文書が meta でスタイルを制限しているときに効かない
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    `::highlight(${HIGHLIGHT_NAME}) { background-color: rgb(255 196 0 / 0.35); }`,
  );
  document.adoptedStyleSheets.push(sheet);
}

/**
 * 文書の中の場所へ移る。枠の履歴に積むと、枠を作り直したあとに、戻っても何も起きない履歴が残る。
 * @param at # で始まる場所
 */
function jump(at: string): void {
  // base 要素があると、# だけのリンクは別のページを指す
  location.replace(`${location.href.split("#")[0]}${at}`);
}

function onClick(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0) return;
  const link =
    event.target instanceof Element ? event.target.closest("a, area") : null;
  // 図のライブラリーは、SVG のリンクを xlink:href で書く
  const href = (
    link?.getAttribute("href") ??
    link?.getAttributeNS("http://www.w3.org/1999/xlink", "href")
  )?.trim();
  if (!href || /^javascript:/i.test(href)) return;
  if (href.startsWith("#")) {
    // 文書が自分で扱うリンクは移らない。文書の処理がこのあとに動くことがあるので、最後に確かめる
    window.addEventListener(
      "click",
      (last) => {
        if (last !== event || event.defaultPrevented) return;
        event.preventDefault();
        send({ type: "tako-markdown:jump", at: href });
        jump(href);
      },
      { once: true },
    );
    return;
  }
  event.preventDefault();
  send({ type: "tako-markdown:link", href });
}

const hasArea = ({ width, height }: DOMRect) => width > 0 || height > 0;

/** 範囲の次にある、大きさのある要素を選ぶ。次になければ、手前で最も近いものにする。 */
function nextSized(range: Range): Range | null {
  const root = document.querySelector("article") ?? document.body;
  const elements = [...root.querySelectorAll("*")];
  const next = firstIndex(
    elements,
    (element) => range.comparePoint(element, 0) > 0,
  );
  const isSized = (element: Element) =>
    !element.closest("[data-tako-highlight], [data-tako-ui]") &&
    hasArea(element.getBoundingClientRect());
  const found =
    elements.slice(next).find(isSized) ??
    elements.slice(0, next).findLast(isSized);
  if (!found) return null;
  const sized = document.createRange();
  sized.selectNode(found);
  return sized;
}

function moveTo(place: Place): Range | null {
  let range = locate(document, place);
  if (!range) return null;
  reveal(range);
  if (place.fragment !== undefined || hasArea(range.getBoundingClientRect()))
    return range;
  // 見えない文は、光らせても見えない。行と先頭は、タグだけの行やスクリプトのことがある
  if (place.quote || (place.heading && !place.line)) return null;
  range = nextSized(range);
  if (range) reveal(range);
  return range;
}

/** 画像の高さが決まるのを待つ。先に位置を戻すと、あとからずれる。 */
async function imagesLoaded(): Promise<void> {
  await Promise.all(
    [...document.images]
      .filter((image) => !image.complete && image.loading !== "lazy")
      .map(
        (image) =>
          new Promise((resolve) => {
            image.addEventListener("load", resolve, { once: true });
            image.addEventListener("error", resolve, { once: true });
          }),
      ),
  );
}

/** 読んでいる位置。隠れると scrollY は 0 になるので、別に持つ。 */
let readingTop = 0;

function savePosition(): void {
  readingTop = window.scrollY;
  send({ type: "tako-markdown:scroll", top: readingTop });
}

/** 読んでいる位置をペインに知らせ、隠れて失われた位置を、出たときに戻す。 */
function keepPosition(): void {
  let visible = true;
  document.addEventListener(
    "scroll",
    () => {
      // 隠れて 0 になった位置は、watchVisible の知らせより先に届くことも、出たあとに届くこともある
      if (visible && hasSize(document.documentElement)) savePosition();
    },
    { passive: true },
  );
  watchVisible(document.documentElement, (shown) => {
    visible = shown;
    if (shown) window.scrollTo({ top: readingTop, behavior: "instant" });
  });
}

/** 枠の URL にある明暗。なければ OS に従う。 */
function firstTheme(): ThemeName {
  const theme = new URLSearchParams(location.search).get("theme");
  if (theme === "light" || theme === "dark") return theme;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** 枠の URL の # の後ろにある、ペインから受け取った値。読んだら消し、文書の中の場所と混ざらないようにする。 */
function takeKey(): string {
  const key = location.hash.slice(1);
  if (key) history.replaceState(null, "", location.href.split("#")[0]);
  return key;
}

async function start(): Promise<void> {
  const { takoError } = document.documentElement.dataset;
  if (takoError !== undefined) {
    send({ type: "tako-markdown:failed", code: takoError });
    return;
  }
  installHighlightStyle();
  document.addEventListener("click", onClick);
  const diagrams = setUpDiagrams(messages);
  const isMarkdown = document.querySelector("article[data-lines]") !== null;
  // HTML の文書は自分の作りを持つので、Markdown だけに足す
  const images = isMarkdown ? setUpImages(messages) : null;
  const tasks = isMarkdown ? setUpTasks(send) : null;
  const toc = isMarkdown
    ? setUpToc({
        labels: messages,
        onMove: savePosition,
        onClose: () => send({ type: "tako-markdown:close-toc" }),
      })
    : null;
  if (isMarkdown) setUpCode(messages);
  const comments = setUpComments(messages, send, isMarkdown ? takeKey() : "");
  comments.setTheme(firstTheme());
  const finder = setUpFind((range) => {
    diagrams.close();
    images?.close();
    reveal(range);
    savePosition();
  });
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || !isFindKey(event)) return;
    event.preventDefault();
    send({ type: "tako-markdown:open-find" });
  });

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const message = event.data as ToDocument;
    if (message?.type === "tako-markdown:theme") {
      const root = document.documentElement;
      comments.setTheme(message.theme);
      // HTML の文書は自分の色を持つので、Markdown だけを合わせる
      if (!isMarkdown || root.dataset.takoTheme === message.theme) return;
      root.dataset.takoTheme = message.theme;
      void diagrams.draw();
    } else if (message?.type === "tako-markdown:layout") {
      if (!isMarkdown) return;
      document.documentElement.toggleAttribute(
        "data-wide",
        !message.layout.readable,
      );
      toc?.setOpen(message.layout.toc);
    } else if (message?.type === "tako-markdown:task-saved") {
      tasks?.saved(message.revision);
    } else if (message?.type === "tako-markdown:threads") {
      comments.setThreads(message.threads, message.active);
    } else if (message?.type === "tako-markdown:find") {
      send({
        type: "tako-markdown:found",
        ...finder.find(message.query, message.to),
      });
    } else if (message?.type === "tako-markdown:show-thread") {
      const range = comments.rangeOf(message.id);
      if (!range) return;
      diagrams.close();
      images?.close();
      reveal(range);
      savePosition();
    } else if (message?.type === "tako-markdown:return") {
      diagrams.close();
      images?.close();
      // # だけだと、先頭へ移る
      if (message.top === null || message.at !== location.hash)
        jump(message.at || "#");
      if (message.top !== null)
        window.scrollTo({ top: message.top, behavior: "instant" });
      savePosition();
      send({ type: "tako-markdown:placed", id: message.id, found: true });
    } else if (message?.type === "tako-markdown:place") {
      // 大きくした図は、文書を覆っている
      diagrams.close();
      images?.close();
      const range = moveTo(message.place);
      // 出た直後だと、このあとに元の位置へ戻されるので、移った先を覚える
      if (range) savePosition();
      if (range && message.highlight) highlight(range, message.highlight);
      send({
        type: "tako-markdown:placed",
        id: message.id,
        found: range !== null,
      });
    }
  });

  const top = Number(new URLSearchParams(location.search).get("top"));
  await Promise.race([
    Promise.all([diagrams.draw(), top > 0 ? imagesLoaded() : null]),
    new Promise((resolve) => setTimeout(resolve, LAYOUT_WAIT_MS)),
  ]);
  if (top > 0) window.scrollTo({ top, behavior: "instant" });
  savePosition();
  keepPosition();
  send({ type: "tako-markdown:ready", toc: toc?.available ?? false });
}

void start();
