import type { Selected } from "../../quote.js";

export interface SelectionLabels {
  comment: string;
  commentHint: string;
  quote: string;
  quoteHint: string;
  selection: string;
  lines: (start: number, end: number) => string;
}

export interface SelectionCard {
  show(rect: DOMRect, place: Omit<Selected, "text">): void;
  hide(): void;
  readonly visible: boolean;
}

/** 選んだ文章への操作を出すカード。文書のスタイルが影響しないよう、別の木に置く。 */
export function createSelectionCard(
  labels: SelectionLabels,
  onComment: () => void,
  onQuote: () => void,
): SelectionCard {
  const host = document.createElement("div");
  host.dataset.takoUi = "";
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483646;";
  host.hidden = true;
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host([hidden]) { display: none !important; }
    .card {
      box-sizing: border-box;
      width: min(280px, calc(100vw - 8px));
      padding: 6px;
      border: 1px solid #4b5563;
      border-radius: 12px;
      background: #1f2933;
      box-shadow: 0 6px 24px rgb(0 0 0 / 0.35);
      color: #fff;
      font: 400 14px/1.4 system-ui, sans-serif;
    }
    p {
      margin: 0;
      padding: 4px 8px 6px;
      overflow: hidden;
      color: #cbd5e1;
      font-size: 12px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    button {
      display: grid;
      grid-template-columns: 24px 1fr;
      width: 100%;
      padding: 8px;
      border: 0;
      border-radius: 8px;
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    button:is(:hover, :focus-visible) { background: #374151; }
    button:focus-visible { outline: 2px solid #5ec2f0; }
    strong { font-weight: 600; }
    small { grid-column: 2; color: #cbd5e1; font-size: 12px; }
  `);
  root.adoptedStyleSheets.push(sheet);
  const card = document.createElement("div");
  card.className = "card";
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", labels.selection);
  const where = document.createElement("p");
  const action = (
    mark: string,
    label: string,
    hint: string,
    run: () => void,
  ) => {
    const button = document.createElement("button");
    button.type = "button";
    const icon = document.createElement("span");
    icon.textContent = mark;
    icon.setAttribute("aria-hidden", "true");
    const name = document.createElement("strong");
    name.textContent = label;
    const small = document.createElement("small");
    small.textContent = hint;
    button.append(icon, name, small);
    // 押したときに選択が消えないようにする
    button.addEventListener("pointerdown", (event) => event.preventDefault());
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", run);
    return button;
  };
  card.append(
    where,
    action("💬", labels.comment, labels.commentHint, onComment),
    action("❝", labels.quote, labels.quoteHint, onQuote),
  );
  root.append(card);
  document.documentElement.append(host);

  return {
    get visible() {
      return !host.hidden;
    },
    show(rect, { lines, headings }) {
      const text = [
        lines ? labels.lines(lines.start, lines.end) : "",
        headings.at(-1) ?? "",
      ]
        .filter(Boolean)
        .join(" · ");
      where.textContent = text;
      where.title = headings.join(" > ");
      where.hidden = text === "";
      host.hidden = false;
      const { width, height } = host.getBoundingClientRect();
      const below = rect.bottom + 8;
      host.style.left = `${Math.max(4, Math.min(rect.right - width / 2, window.innerWidth - width - 4))}px`;
      host.style.top = `${Math.max(4, below + height < window.innerHeight ? below : rect.top - height - 8)}px`;
    },
    hide() {
      host.hidden = true;
    },
  };
}
