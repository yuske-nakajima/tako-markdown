import {
  openTakoSession,
  sendTakoConversation,
} from "@yuske-nakajima/tako-plugin-kit";
import type { ConversationView, OutgoingMessage } from "../../chat.js";
import type { OpenedDocument } from "../../messages.js";
import { messages } from "../language.js";
import { ask } from "./dialog.js";
import { button, element } from "./dom.js";
import { request } from "./request.js";

const EMPTY: ConversationView = { session: null, state: "idle", folder: null };

export interface ConversationHost {
  notice(text: string): void;
  fail(error: unknown): void;
  /** 文書の、会話を始めたことのあるフォルダーを読んだとき。 */
  onFolder(path: string, folder: string | null): void;
}

/** コメントに答える、文書ごとの会話。様子を出し、コメントを送る。 */
export class Conversation {
  readonly status = element("div", { className: "status", hidden: true });
  readonly #host: ConversationHost;
  #document: OpenedDocument | null = null;
  #view = EMPTY;
  #latest = 0;
  #sending = 0;
  /** 描いた内容。同じものを描き直すと、押している途中のボタンとフォーカスが消える。 */
  #drawn = "";

  constructor(host: ConversationHost) {
    this.#host = host;
    this.status.setAttribute("role", "status");
  }

  /** 出している文書が変わったら、その文書の会話に切り替える。 */
  async show(document: OpenedDocument | null): Promise<void> {
    const isNew = document?.path !== this.#document?.path;
    this.#document = document;
    if (isNew) this.#set(EMPTY);
    await this.refresh();
  }

  async refresh(): Promise<void> {
    this.#latest += 1;
    const current = this.#latest;
    if (!this.#document) return;
    const view = await request<ConversationView>(
      `/chat?document=${encodeURIComponent(this.#document.id)}`,
    );
    if (current === this.#latest) this.#set(view);
  }

  /**
   * 文書の会話に送る。利用者の操作の直後しか送れない。
   * @returns 送れたか。送れなかったときは、理由を知らせてある
   */
  async send({
    message,
    conversation,
    isNewFolder,
  }: OutgoingMessage): Promise<boolean> {
    // コメントしただけで、開いた文書のフォルダーの設定が読まれないようにする
    if (
      isNewFolder &&
      (await ask(
        messages.startChat,
        [conversation.cwd, messages.startChatHint],
        [{ value: "start", label: messages.start, kind: "primary" }],
      )) === null
    ) {
      this.#host.notice(messages.notStarted);
      return false;
    }
    this.#count(1);
    try {
      const session = await sendTakoConversation(message, conversation);
      if (session === null) {
        this.#host.notice(messages.notSent);
        return false;
      }
      // 会話には届いているので、覚えられなくても送れたものとして扱う
      await request("/chat/link", { key: conversation.key, session }).catch(
        (error) => this.#host.fail(error),
      );
      return true;
    } finally {
      this.#count(-1);
    }
  }

  #count(change: number): void {
    this.#sending += change;
    this.#draw();
  }

  #set(view: ConversationView): void {
    this.#view = view;
    if (this.#document) this.#host.onFolder(this.#document.path, view.folder);
    this.#draw();
  }

  #draw(): void {
    const { state, session } = this.#view;
    const label =
      state === "waiting"
        ? messages.waitingPermission
        : state === "working"
          ? messages.thinking
          : this.#sending > 0
            ? messages.sending
            : "";
    const drawn = JSON.stringify([state, session, label]);
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    this.status.dataset.state = state;
    this.status.replaceChildren(
      element("span", {}, label),
      session === null
        ? ""
        : button(messages.openChat, () => openTakoSession(session), {
            className: state === "waiting" ? "primary" : "",
          }),
    );
    this.status.hidden = label === "" && session === null;
  }
}
