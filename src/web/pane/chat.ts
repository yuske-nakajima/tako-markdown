import {
  openTakoSession,
  sendTakoConversation,
  sendTakoMessage,
} from "@yuske-nakajima/tako-plugin-kit";
import type { ChatEntryView, ChatView, OutgoingMessage } from "../../chat.js";
import type { OpenedDocument } from "../../messages.js";
import { messages } from "../language.js";
import { createComposer } from "./composer.js";
import { ask } from "./dialog.js";
import { button, element } from "./dom.js";
import { request } from "./request.js";

const EMPTY: ChatView = { session: null, state: "idle", entries: [] };
/** 末尾を見ているとみなす、残りの長さ。 */
const NEAR_END = 40;

export interface ChatHost {
  notice(text: string): void;
  fail(error: unknown): void;
  openThread(id: string): void;
  /** 会話の欄を含む、スクロールする箱。 */
  scroller: HTMLElement;
}

/** MCP のツールの名前から、サーバーの名前を除く。 */
const toolName = (name: string) => name.split("__").at(-1) ?? name;

/** 文書の会話で起きたことと、いつも下に出す入力欄。 */
export class ChatPanel {
  readonly feed = element("div", { className: "chat", hidden: true });
  readonly dock = element("div", { className: "dock", hidden: true });
  readonly #host: ChatHost;
  readonly #status = element("div", { className: "status" });
  readonly #destination = element("select");
  readonly #form = element("div");
  #document: OpenedDocument | null = null;
  #view = EMPTY;
  #latest = 0;
  #sending = 0;
  /** 送る前に、欄に出ていた最後のものの時刻。 */
  #sentAfter = 0;
  /** 送ったあと、その文が会話の欄に出るまで、末尾を見せる。 */
  #isFollowing = false;
  /** 最後に送れなかった理由。 */
  #reason = "";
  /** 最後に描いた中身。同じなら描き直さない。 */
  #drawn = "";

  constructor(host: ChatHost) {
    this.#host = host;
    this.#status.setAttribute("role", "status");
    this.#destination.append(
      new Option(messages.toDocument, "document"),
      new Option(messages.toOpened, "opened"),
    );
    this.dock.append(
      this.#status,
      element(
        "label",
        { className: "destination" },
        element("span", {}, messages.destination),
        this.#destination,
      ),
      this.#form,
    );
  }

  /** 出している文書が変わったら、その文書の会話に切り替える。 */
  async show(document: OpenedDocument | null): Promise<void> {
    if (document?.path !== this.#document?.path) {
      this.#view = EMPTY;
      this.#form.replaceChildren();
      if (document)
        this.#form.append(
          createComposer({
            key: `chat:${document.path}`,
            placeholder: messages.chatPlaceholder,
            onSubmit: (text, images) => this.#submit(text, images),
            onError: (error) => this.#host.fail(error),
            onNotice: (text) => this.#host.notice(text),
          }).form,
        );
    }
    this.#document = document;
    this.dock.hidden = document === null;
    this.#draw();
    await this.refresh();
  }

  async refresh(): Promise<void> {
    this.#latest += 1;
    const current = this.#latest;
    if (!this.#document) return;
    const view = await request<ChatView>(
      `/chat?document=${encodeURIComponent(this.#document.id)}`,
    );
    if (current !== this.#latest) return;
    this.#view = view;
    this.#draw();
  }

  /**
   * 選んでいる送り先に送る。利用者の操作の直後しか送れない。
   * @returns 送れたか。送れなかったときは、理由を知らせてある
   */
  async send({
    message,
    conversation,
    isNewFolder,
  }: OutgoingMessage): Promise<boolean> {
    if (this.#destination.value === "opened") {
      const sent = await sendTakoMessage(message);
      if (!sent) return this.#refuse(messages.notSent);
      this.#host.notice(messages.sentToOpened);
      return true;
    }
    // コメントしただけで、開いた文書のフォルダーの設定が読まれないようにする
    if (
      isNewFolder &&
      (await ask(
        messages.startChat,
        [conversation.cwd, messages.startChatHint],
        [{ value: "start", label: messages.start, kind: "primary" }],
      )) === null
    )
      return this.#refuse(messages.notStarted);
    this.#sending += 1;
    this.#draw();
    try {
      const session = await sendTakoConversation(message, conversation);
      if (session === null) return this.#refuse(messages.notSentToDocument);
      // 会話には届いているので、覚えられなくても送れたものとして扱う
      await request("/chat/link", { key: conversation.key, session }).catch(
        (error) => this.#host.fail(error),
      );
      return true;
    } finally {
      this.#sending -= 1;
      this.#draw();
    }
  }

  async #submit(
    text: string,
    images: Array<{ name: string; type: string; data: string }>,
  ): Promise<void> {
    this.#sentAfter = this.#view.entries.at(-1)?.at ?? 0;
    const outgoing = await request<OutgoingMessage>("/chat/compose", {
      document: this.#document?.id,
      text,
      images,
    });
    if (!(await this.send(outgoing)))
      // 書いたものを欄に残す。理由は send が知らせている
      throw Object.assign(new Error(this.#reason), { code: "comment" });
    this.#isFollowing = true;
    this.#scrollToEnd();
    void this.refresh().catch(() => {});
  }

  #refuse(reason: string): false {
    this.#reason = reason;
    this.#host.notice(reason);
    return false;
  }

  #scrollToEnd(): void {
    const { scroller } = this.#host;
    scroller.scrollTop = scroller.scrollHeight;
  }

  #draw(): void {
    const { entries, state, session } = this.#view;
    const drawn = JSON.stringify([this.#view, this.#sending > 0]);
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    const { scroller } = this.#host;
    const isAtEnd =
      this.#isFollowing ||
      (!this.feed.hidden &&
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <
          NEAR_END);
    this.feed.hidden = entries.length === 0;
    this.feed.replaceChildren(
      element("strong", {}, messages.documentChat),
      ...entries.map((entry) => this.#drawEntry(entry)),
    );
    if (isAtEnd) this.#scrollToEnd();
    if (entries.some(({ kind, at }) => kind === "user" && at > this.#sentAfter))
      this.#isFollowing = false;
    const label =
      state === "waiting"
        ? messages.waitingPermission
        : state === "working"
          ? messages.thinking
          : this.#sending > 0
            ? messages.sending
            : "";
    this.#status.replaceChildren(
      element("span", {}, label),
      session === null
        ? ""
        : button(messages.openChat, () => openTakoSession(session), {
            className: state === "waiting" ? "primary" : "",
          }),
    );
    this.#status.hidden = label === "" && session === null;
  }

  #drawEntry(entry: ChatEntryView): HTMLElement {
    if (entry.kind === "assistant") {
      const text = element("div", { className: "text reply" });
      // サーバーが、返事の中の HTML を文字にし、リンクと画像を絞ってから描いたもの
      text.innerHTML = entry.html;
      return element("section", { className: "agent" }, text);
    }
    if (entry.kind === "tool") {
      const { name, detail, state } = entry;
      const row = element(
        "div",
        { className: "tool", title: detail },
        element("span", { className: "name" }, toolName(name)),
        element("code", {}, detail),
        element("span", {}, messages.toolStates[state]),
      );
      row.dataset.state = state;
      return row;
    }
    const { text, images, thread } = entry;
    return element(
      "section",
      { className: "user" },
      element("div", { className: "text" }, text),
      images > 0 && element("small", {}, messages.imageCount(images)),
      thread !== undefined &&
        button(messages.openThread, () => this.#host.openThread(thread)),
    );
  }
}
