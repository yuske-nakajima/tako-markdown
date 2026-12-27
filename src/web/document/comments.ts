import type { Anchor } from "../../anchor.js";
import type { FromDocument } from "../../messages.js";
import { anchorOfRange, locateAnchors } from "./locate.js";

const NAME = "tako-markdown-comment";
const ACTIVE_NAME = "tako-markdown-comment-active";
/** 選び終わるのを待つ時間。 */
const SELECTION_SETTLE_MS = 200;
/** スクリプトが描き変えた文字を探し直す間隔。文書全体を読むので、続けて行わない。 */
const RELOCATE_MS = 1500;

export interface DocumentComments {
  setThreads(
    threads: Array<{ id: string; anchor: Anchor }>,
    active: string | null,
  ): void;
  /** @returns 文章が見つからなければ null */
  rangeOf(id: string): Range | null;
}

/** 文書のスタイルが影響しないよう、ボタンを別の木に置く。 */
function createButton(label: string): {
  host: HTMLElement;
  button: HTMLButtonElement;
} {
  const host = document.createElement("div");
  host.dataset.takoUi = "";
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483646;";
  host.hidden = true;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = `💬 ${label}`;
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host([hidden]) { display: none !important; }
    button {
      min-height: 32px;
      padding: 0 12px;
      border: 1px solid #0a6aa1;
      border-radius: 9999px;
      background: #0a6aa1;
      box-shadow: 0 2px 8px rgb(0 0 0 / 0.3);
      color: #fff;
      font: 500 14px/1 system-ui, sans-serif;
      white-space: nowrap;
      cursor: pointer;
    }
    button:focus-visible { outline: 2px solid #5ec2f0; outline-offset: 2px; }
  `);
  root.adoptedStyleSheets.push(sheet);
  root.append(button);
  return { host, button };
}

/** 選んだ文章にコメントするボタンと、コメントのある文章の印を出す。 */
export function setUpComments(
  labels: { comment: string },
  send: (message: FromDocument) => void,
): DocumentComments {
  const registry = globalThis.CSS?.highlights;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    ::highlight(${NAME}) { background-color: rgb(94 194 240 / 0.28); }
    ::highlight(${ACTIVE_NAME}) { background-color: rgb(94 194 240 / 0.6); }
  `);
  document.adoptedStyleSheets.push(sheet);

  const { host, button } = createButton(labels.comment);
  document.documentElement.append(host);
  let threads: Array<{ id: string; anchor: Anchor }> = [];
  let active: string | null = null;
  let ranges = new Map<string, Range>();

  const selectedRange = (): Range | null => {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0)
      return null;
    const range = selection.getRangeAt(0);
    return range.toString().trim() ? range : null;
  };
  const showButton = () => {
    const rects = selectedRange()?.getClientRects();
    const last = rects?.[rects.length - 1];
    host.hidden = !last;
    if (!last) return;
    const { width, height } = host.getBoundingClientRect();
    const below = last.bottom + 8;
    host.style.left = `${Math.max(4, Math.min(last.right - width / 2, window.innerWidth - width - 4))}px`;
    host.style.top = `${Math.max(4, below + height < window.innerHeight ? below : last.top - height - 8)}px`;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener("selectionchange", () => {
    host.hidden = true;
    clearTimeout(timer);
    timer = setTimeout(showButton, SELECTION_SETTLE_MS);
  });
  document.addEventListener("scroll", showButton, {
    passive: true,
    capture: true,
  });
  // 押したときに選択が消えないようにする
  button.addEventListener("pointerdown", (event) => event.preventDefault());
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", () => {
    const range = selectedRange();
    const anchor = range && anchorOfRange(document, range);
    document.getSelection()?.removeAllRanges();
    host.hidden = true;
    if (anchor) send({ type: "tako-markdown:comment", anchor });
  });

  const draw = () => {
    if (!registry) return;
    const passive = new Highlight();
    const chosen = new Highlight();
    for (const [id, range] of ranges)
      (id === active ? chosen : passive).add(range);
    chosen.priority = 1;
    registry.set(NAME, passive);
    registry.set(ACTIVE_NAME, chosen);
  };
  const place = () => {
    const found = locateAnchors(
      document,
      threads.map(({ anchor }) => anchor),
    );
    ranges = new Map(
      threads
        .flatMap(({ id }, index) => {
          const range = found[index];
          return range ? [[id, range] as [string, Range]] : [];
        })
        .sort(([, a], [, b]) =>
          a.compareBoundaryPoints(Range.START_TO_START, b),
        ),
    );
    draw();
    send({ type: "tako-markdown:threads-placed", ids: [...ranges.keys()] });
  };

  let relocating: ReturnType<typeof setTimeout> | undefined;
  new MutationObserver(() => {
    const isLost =
      ranges.size < threads.length ||
      [...ranges.values()].some(
        (range) => range.collapsed || !range.startContainer.isConnected,
      );
    if (!isLost || relocating !== undefined) return;
    relocating = setTimeout(() => {
      relocating = undefined;
      place();
    }, RELOCATE_MS);
  }).observe(document.body, {
    childList: true,
    characterData: true,
    subtree: true,
  });

  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || selectedRange()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("a, button, input, select, textarea, summary")) return;
    const isAt = (range: Range) =>
      [...range.getClientRects()].some(
        ({ left, right, top, bottom }) =>
          event.clientX >= left &&
          event.clientX <= right &&
          event.clientY >= top &&
          event.clientY <= bottom,
      );
    // 重なっているときは、短い文章へのコメントを選ぶ
    const [hit] = [...ranges]
      .filter(([, range]) => isAt(range))
      .sort(([, a], [, b]) => a.toString().length - b.toString().length);
    if (hit) send({ type: "tako-markdown:open-thread", id: hit[0] });
  });

  return {
    setThreads(next, chosen) {
      active = chosen;
      if (JSON.stringify(next) === JSON.stringify(threads)) {
        draw();
        return;
      }
      threads = next;
      place();
    },
    rangeOf: (id) => ranges.get(id) ?? null,
  };
}
