/** 明るいときと暗いときの色。GitHub の配色に合わせる。 */
const COLORS: Record<string, [light: string, dark: string]> = {
  keyword: ["#cf222e", "#ff7b72"],
  entity: ["#6639ba", "#d2a8ff"],
  constant: ["#0550ae", "#79c0ff"],
  string: ["#0a3069", "#a5d6ff"],
  variable: ["#953800", "#ffa657"],
  comment: ["#59636e", "#9198a1"],
  tag: ["#0550ae", "#7ee787"],
  inserted: ["#116329", "#aff5b4"],
  deleted: ["#82071e", "#ffdcd7"],
};
const COPIED_MS = 1500;

/** コードに色を付ける。要素で囲むと引用を探せなくなるので、範囲の指定だけで付ける。 */
function colorCode(): void {
  const registry = globalThis.CSS?.highlights;
  if (!registry) return;
  const highlights = new Map<string, Highlight>();
  for (const code of document.querySelectorAll<HTMLElement>(
    "article code[data-tokens]",
  )) {
    const text = code.firstChild;
    if (!(text instanceof Text) || code.childNodes.length !== 1) continue;
    for (const token of code.dataset.tokens?.split(" ") ?? []) {
      const [name = "", start, end] = token.split(":");
      if (!COLORS[name] || !(Number(end) <= text.length)) continue;
      const highlight = highlights.get(name) ?? new Highlight();
      highlights.set(name, highlight);
      highlight.add(
        new StaticRange({
          startContainer: text,
          startOffset: Number(start),
          endContainer: text,
          endOffset: Number(end),
        }),
      );
    }
  }
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    [...highlights.keys()]
      .map((name) => {
        const [light, dark] = COLORS[name] as [string, string];
        return `::highlight(tako-code-${name}) { color: light-dark(${light}, ${dark}); }`;
      })
      .join("\n"),
  );
  document.adoptedStyleSheets.push(sheet);
  for (const [name, highlight] of highlights) {
    // 指し示しとコメントの色を、コードの色より優先する
    highlight.priority = -1;
    registry.set(`tako-code-${name}`, highlight);
  }
}

/** オリジンのない枠では Clipboard API を使えないので、選択した文字を写す。 */
function copyText(text: string): boolean {
  const focused = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.style.cssText = "position: fixed; top: 0; opacity: 0;";
  document.body.append(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

/** コードの囲みに、写すボタンを付ける。 */
function addCopyButtons(labels: {
  copy: string;
  copied: string;
  copyFailed: string;
}): void {
  for (const code of document.querySelectorAll<HTMLElement>(
    "article pre:not(.diagram) > code",
  )) {
    const pre = code.parentElement as HTMLElement;
    const box = document.createElement("div");
    box.className = "code-box";
    pre.replaceWith(box);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-copy";
    button.dataset.takoUi = "";
    const label = (text: string) => {
      button.textContent = text;
      button.setAttribute("aria-label", text);
    };
    label(labels.copy);
    let timer: ReturnType<typeof setTimeout> | undefined;
    button.addEventListener("click", () => {
      const copied = copyText((code.textContent ?? "").replace(/\n$/, ""));
      label(copied ? labels.copied : labels.copyFailed);
      clearTimeout(timer);
      timer = setTimeout(() => label(labels.copy), COPIED_MS);
    });
    box.append(pre, button);
  }
}

export function setUpCode(labels: {
  copy: string;
  copied: string;
  copyFailed: string;
}): void {
  colorCode();
  addCopyButtons(labels);
}
