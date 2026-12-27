import { messages } from "../language.js";
import { button, element } from "./dom.js";

export interface Choice<T extends string> {
  value: T;
  label: string;
  /** 主な操作は 1 つだけにする。Enter でも選べる。 */
  kind?: "primary" | "danger";
}

/**
 * 聞く画面を出す。枠の中では window.confirm と window.prompt を使えない。
 * @returns 選んだもの。やめたときは null
 */
export function ask<T extends string>(
  title: string,
  body: Array<Node | string>,
  choices: Choice<T>[],
): Promise<T | null> {
  return new Promise((resolve) => {
    let answer: T | null = null;
    const dialog = element("dialog");
    dialog.setAttribute("aria-label", title);
    const form = element(
      "form",
      {},
      element("strong", {}, title),
      ...body.map((part) =>
        typeof part === "string" ? element("p", {}, part) : part,
      ),
      element(
        "div",
        { className: "actions" },
        button(messages.cancel, () => dialog.close()),
        ...choices.map(({ value, label, kind }) => {
          const choice = button(
            label,
            () => {},
            kind ? { className: kind } : {},
          );
          choice.type = "submit";
          choice.value = value;
          return choice;
        }),
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      answer = (event.submitter as HTMLButtonElement | null)?.value as T;
      dialog.close();
    });
    dialog.append(form);
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(answer);
    });
    document.body.append(dialog);
    dialog.showModal();
    form
      .querySelector<HTMLElement>("input, textarea, button[type=submit]")
      ?.focus();
  });
}

/** 名前の付いた入力欄を作る。 */
export function field<T extends HTMLElement>(
  label: string,
  input: T,
  hint = "",
): HTMLElement {
  return element(
    "label",
    {},
    element("span", {}, label),
    input,
    hint && element("small", {}, hint),
  );
}
