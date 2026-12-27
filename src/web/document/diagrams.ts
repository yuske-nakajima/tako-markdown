import type { MermaidConfig } from "mermaid";
import { untilVisible } from "../visible.js";

interface Mermaid {
  initialize(config: MermaidConfig): void;
  render(id: string, source: string): Promise<{ svg: string }>;
}

declare global {
  interface Window {
    mermaid?: Mermaid;
  }
}

export interface Diagrams {
  /** 図を描く。描けない図は、理由と元の文を出す。もう一度呼ぶと、明暗を合わせて描き直す。 */
  draw(): Promise<void>;
  /** 大きくした図を閉じる。 */
  close(): void;
}

export function setUpDiagrams(labels: {
  expand: string;
  close: string;
}): Diagrams {
  const nodes = [
    ...document.querySelectorAll<HTMLElement>("article pre.diagram"),
  ];
  const sources = nodes.map((node) => node.textContent ?? "");
  let generation = 0;
  let closeOverlay = () => {};

  const button = (label: string, text: string, onClick: () => void) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = text;
    element.title = label;
    element.setAttribute("aria-label", label);
    element.addEventListener("click", onClick);
    return element;
  };

  const expand = (node: HTMLElement) => {
    const svg = node.querySelector("svg");
    if (!svg) return;
    closeOverlay();
    const overlay = document.createElement("div");
    overlay.className = "diagram-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    // 枠いっぱいに広がるよう、大きさの指定を外す
    const copy = svg.cloneNode(true) as SVGElement;
    copy.removeAttribute("width");
    copy.removeAttribute("height");
    copy.style.removeProperty("max-width");
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      closeOverlay();
    };
    closeOverlay = () => {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      closeOverlay = () => {};
    };
    const close = button(labels.close, "×", () => closeOverlay());
    overlay.append(copy, close);
    document.body.append(overlay);
    document.addEventListener("keydown", onKey);
    close.focus();
  };

  const draw = async () => {
    const { mermaid } = window;
    if (!mermaid || nodes.length === 0) return;
    generation += 1;
    const current = generation;
    // 隠れた画面では文字の大きさを測れないので、出てから描く
    await untilVisible(document.documentElement);
    if (current !== generation) return;
    closeOverlay();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme:
        getComputedStyle(document.documentElement).colorScheme === "dark"
          ? "dark"
          : "default",
    });
    for (const [index, node] of nodes.entries()) {
      const id = `tako-diagram-${current}-${index}`;
      const source = sources[index] ?? "";
      try {
        const { svg } = await mermaid.render(id, source);
        if (current !== generation) return;
        node.innerHTML = svg;
        node.append(button(labels.expand, "⤢", () => expand(node)));
      } catch (error) {
        // 失敗した render は、描くための一時的な要素を body に残す
        document.getElementById(`d${id}`)?.remove();
        if (current !== generation) return;
        const reason = document.createElement("div");
        reason.className = "diagram-error";
        reason.textContent = `Mermaid: ${error instanceof Error ? error.message : String(error)}`;
        const code = document.createElement("code");
        code.textContent = source;
        node.replaceChildren(reason, code);
      }
    }
  };
  return { draw, close: () => closeOverlay() };
}
