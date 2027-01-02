import {
  staticVariables,
  type ThemeName,
  themes,
  themeVariables,
} from "@yuske-nakajima/tako-plugin-kit";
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
  setTheme(theme: ThemeName): void;
  show(rect: DOMRect, place: Omit<Selected, "text">): void;
  hide(): void;
  readonly visible: boolean;
}

const declare = (variables: Record<string, string>) =>
  Object.entries(variables)
    .map(([name, value]) => `${name}: ${value};`)
    .join(" ");

/** HTML の文書には tako の変数がないので、カードに持たせる。 */
const THEME = `
  :host { ${declare({ ...staticVariables(), ...themeVariables(themes.light) })} }
  :host([data-theme="dark"]) { ${declare(themeVariables(themes.dark))} }
`;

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
    ${THEME}
    :host([hidden]) { display: none !important; }
    .card {
      box-sizing: border-box;
      width: min(280px, calc(100vw - 8px));
      border: 1px solid var(--tako-color-border);
      background: var(--tako-color-background);
      box-shadow: var(--tako-shadow-overlay);
      color: var(--tako-color-text);
      font: 400 var(--tako-font-size-md)/1.4 var(--tako-font-sans);
    }
    p {
      margin: 0;
      padding: 6px 12px;
      overflow: hidden;
      border-bottom: 1px solid var(--tako-color-border);
      color: var(--tako-color-text-muted);
      font-size: var(--tako-font-size-sm);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    button {
      display: grid;
      grid-template-columns: 24px 1fr;
      width: 100%;
      padding: 8px 12px;
      border: 0;
      border-radius: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    button:is(:hover, :focus-visible) { background: var(--tako-color-surface); }
    button:focus-visible { outline: 2px solid var(--tako-color-brand); outline-offset: -2px; }
    strong { font-weight: var(--tako-font-weight-medium); }
    small {
      grid-column: 2;
      color: var(--tako-color-text-muted);
      font-size: var(--tako-font-size-sm);
    }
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
    setTheme(theme) {
      host.dataset.theme = theme;
    },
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
