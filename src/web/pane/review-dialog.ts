import type { ReviewClient } from "../../chat.js";
import { messages } from "../language.js";
import { button, element } from "./dom.js";

const CLIENTS: Record<ReviewClient, string> = {
  claude: "Claude Code",
  codex: "Codex",
};

export interface ReviewDialog {
  /** @param client つながっている会話の名前。つながっていなければ null */
  update(client: string | null): void;
}

/**
 * ほかの会話にレビューを頼む手順と、つながったかを出す。
 * @param copy 依頼の文をコピーする。できたかを返す
 */
export function openReviewDialog(options: {
  connected: string | null;
  copy: (client: ReviewClient) => Promise<boolean>;
  onClose: () => void;
}): ReviewDialog {
  let client: ReviewClient = "claude";
  let connected = options.connected;
  let copied = false;
  const dialog = element("dialog", { className: "review-dialog" });
  dialog.setAttribute("aria-label", messages.askReview);
  const status = element("p", { className: "connection" });
  status.setAttribute("role", "status");
  const paste = element("span");
  const copy = button(
    messages.copyRequest,
    () => {
      const chosen = client;
      void options.copy(chosen).then((done) => {
        copied = done && chosen === client;
        draw();
      });
    },
    { className: "primary" },
  );
  const choices = (Object.keys(CLIENTS) as ReviewClient[]).map((value) => {
    const radio = element("input");
    radio.type = "radio";
    radio.name = "client";
    radio.checked = value === client;
    radio.addEventListener("change", () => {
      client = value;
      copied = false;
      draw();
    });
    return element("label", {}, radio, CLIENTS[value]);
  });
  const steps = [
    element("li", {}, element("span", {}, messages.stepCopy), copy),
    element("li", {}, paste),
    element("li", {}, element("span", {}, messages.stepComment)),
  ];
  const draw = () => {
    paste.textContent = messages.stepPaste(CLIENTS[client]);
    const state =
      connected !== null ? "connected" : copied ? "pasting" : "waiting";
    status.dataset.state = state;
    status.textContent =
      connected !== null
        ? messages.connected(connected)
        : copied
          ? messages.waitingPaste
          : messages.notConnected;
    const at = connected !== null ? 2 : copied ? 1 : 0;
    for (const [index, step] of steps.entries()) {
      step.toggleAttribute("data-done", index < at);
      if (index === at) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    }
  };
  const group = element("div", { className: "clients" }, ...choices);
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", messages.reviewClient);
  dialog.append(
    element(
      "form",
      {},
      element("strong", {}, messages.askReview),
      element("p", {}, messages.reviewHint),
      group,
      element("ol", {}, ...steps),
      status,
      element(
        "div",
        { className: "actions" },
        button(messages.dismiss, () => dialog.close()),
      ),
    ),
  );
  dialog.addEventListener("submit", (event) => event.preventDefault());
  dialog.addEventListener("close", () => {
    dialog.remove();
    options.onClose();
  });
  draw();
  document.body.append(dialog);
  dialog.showModal();
  copy.focus();
  return {
    update(next) {
      if (next === connected) return;
      connected = next;
      draw();
    },
  };
}
