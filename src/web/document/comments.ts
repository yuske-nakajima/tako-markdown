import type { ThemeName } from "@yuske-nakajima/tako-plugin-kit";
import type { Anchor } from "../../anchor.js";
import type { FromDocument } from "../../messages.js";
import { cutText } from "../../quote.js";
import { anchorOfRange, locateAnchors, placeOfRange } from "./locate.js";
import { createSelectionCard, type SelectionLabels } from "./selection-card.js";

const NAME = "tako-markdown-comment";
const ACTIVE_NAME = "tako-markdown-comment-active";
/** 選び終わるのを待つ時間。 */
const SELECTION_SETTLE_MS = 200;
/** スクリプトが描き変えた文字を探し直す間隔。文書全体を読むので、続けて行わない。 */
const RELOCATE_MS = 1500;

export interface DocumentComments {
  setTheme(theme: ThemeName): void;
  setThreads(
    threads: Array<{ id: string; anchor: Anchor }>,
    active: string | null,
  ): void;
  /** @returns 文章が見つからなければ null */
  rangeOf(id: string): Range | null;
}

/**
 * 選んだ文章への操作と、コメントのある文章の印を出す。
 * @param key 選択の知らせに添える、ペインから受け取った値
 */
export function setUpComments(
  labels: SelectionLabels,
  send: (message: FromDocument) => void,
  key: string,
): DocumentComments {
  const registry = globalThis.CSS?.highlights;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    ::highlight(${NAME}) { background-color: rgb(94 194 240 / 0.28); }
    ::highlight(${ACTIVE_NAME}) { background-color: rgb(94 194 240 / 0.6); }
  `);
  document.adoptedStyleSheets.push(sheet);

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
  const finish = (work: (range: Range) => void) => () => {
    const range = selectedRange();
    dismiss();
    if (range) work(range);
  };
  const card = createSelectionCard(
    labels,
    finish((range) => {
      const anchor = anchorOfRange(document, range);
      document.getSelection()?.removeAllRanges();
      if (anchor) send({ type: "tako-markdown:comment", anchor });
    }),
    finish((range) => {
      const place = placeOfRange(document, range);
      // range の文字には、段落の間の改行が入らない
      const text = cutText(document.getSelection()?.toString() ?? "");
      if (place)
        send({ type: "tako-markdown:quote", selected: { ...place, text } });
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isPressed = false;
  /** ペインに知らせた選択。 */
  let reported = "null";
  const report = (range: Range | null) => {
    const selected = place &&
      range && {
        ...place,
        // range の文字には、段落の間の改行が入らない
        text: cutText(document.getSelection()?.toString() ?? ""),
      };
    const next = JSON.stringify(selected);
    if (next === reported) return;
    reported = next;
    send({ type: "tako-markdown:selection", selected, key });
  };
  /** 閉じたあとは、選び直すまで出さない。 */
  let place: ReturnType<typeof placeOfRange> = null;
  const dismiss = () => {
    clearTimeout(timer);
    timer = undefined;
    place = null;
    card.hide();
  };
  const showCard = () => {
    const rects = selectedRange()?.getClientRects();
    const last = rects?.[rects.length - 1];
    if (last && place) card.show(last, place);
    else card.hide();
  };
  const read = () => {
    timer = undefined;
    const range = selectedRange();
    place = range && placeOfRange(document, range);
    report(range);
  };
  const settle = () => {
    clearTimeout(timer);
    if (isPressed) return;
    timer = setTimeout(() => {
      read();
      showCard();
    }, SELECTION_SETTLE_MS);
  };
  document.addEventListener("selectionchange", () => {
    dismiss();
    // 外したことをすぐに知らせないと、同じ文章を選び直しても、変わっていないことになる
    if (!selectedRange()) report(null);
    settle();
  });
  // 文書のスクリプトが止めても届くよう、先に受け取る
  window.addEventListener(
    "pointerdown",
    ({ target }) => {
      if (target instanceof Element && target.closest("[data-tako-ui]")) return;
      isPressed = true;
      dismiss();
    },
    true,
  );
  for (const type of ["pointerup", "pointercancel"])
    window.addEventListener(
      type,
      () => {
        if (!isPressed) return;
        isPressed = false;
        settle();
      },
      true,
    );
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !card.visible) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    },
    true,
  );
  window.addEventListener("blur", () => {
    // 選んですぐにチャットへ移っても、選んだ文章を添える
    if (timer !== undefined) read();
    dismiss();
  });
  document.addEventListener("scroll", showCard, {
    passive: true,
    capture: true,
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
  const placeThreads = () => {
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
      placeThreads();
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
    setTheme: card.setTheme,
    setThreads(next, chosen) {
      active = chosen;
      if (JSON.stringify(next) === JSON.stringify(threads)) {
        draw();
        return;
      }
      threads = next;
      placeThreads();
    },
    rangeOf: (id) => ranges.get(id) ?? null,
  };
}
