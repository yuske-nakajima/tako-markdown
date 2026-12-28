import type { FindStep } from "../../messages.js";
import { messages } from "../language.js";
import { button, element, icon } from "./dom.js";

const TYPING_MS = 150;

/** 文書の中を検索する欄。 */
export class FindBar {
  readonly #root: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #find: (query: string, to: FindStep) => void;
  readonly #input = element("input");
  readonly #count = element("span", { className: "count" });
  #typing: ReturnType<typeof setTimeout> | undefined;

  constructor(
    root: HTMLElement,
    toggle: HTMLButtonElement,
    find: (query: string, to: FindStep) => void,
  ) {
    this.#root = root;
    this.#toggle = toggle;
    this.#find = find;
    this.#input.type = "search";
    this.#input.placeholder = messages.find;
    this.#input.setAttribute("aria-label", messages.find);
    this.#count.setAttribute("role", "status");
    root.append(
      this.#input,
      this.#count,
      button(icon("up"), () => this.#step("previous"), {
        name: messages.findPrevious,
      }),
      button(icon("down"), () => this.#step("next"), {
        name: messages.findNext,
      }),
      button("×", () => this.close(), { name: messages.dismiss }),
    );
    this.#input.addEventListener("input", () => {
      clearTimeout(this.#typing);
      this.#typing = setTimeout(() => this.#step("first"), TYPING_MS);
    });
    root.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.close();
      else if (
        event.key === "Enter" &&
        event.target === this.#input &&
        !event.isComposing
      )
        this.#step(event.shiftKey ? "previous" : "next");
      else return;
      event.preventDefault();
    });
    toggle.addEventListener("click", () =>
      root.hidden ? this.open() : this.close(),
    );
  }

  open(): void {
    this.#show();
    this.#input.focus();
    this.#input.select();
    if (this.#input.value) this.#step("stay");
  }

  close(): void {
    clearTimeout(this.#typing);
    this.#root.hidden = true;
    this.#toggle.setAttribute("aria-pressed", "false");
    this.#find("", "stay");
  }

  /** 文字を入れて、その一致へ移る。入力欄には移らない。 */
  search(query: string, to: FindStep): void {
    this.#input.value = query;
    this.#show();
    this.#step(to);
  }

  /** 文書を読み直したときに、読んでいる位置を変えずに印を付け直す。 */
  refresh(): void {
    if (!this.#root.hidden) this.#step("stay");
  }

  setResult({ current, total }: { current: number; total: number }): void {
    this.#count.textContent =
      this.#input.value.trim() === "" ? "" : `${current}/${total}`;
  }

  #show(): void {
    this.#root.hidden = false;
    this.#toggle.setAttribute("aria-pressed", "true");
  }

  #step(to: FindStep): void {
    clearTimeout(this.#typing);
    this.#find(this.#input.value, to);
  }
}
