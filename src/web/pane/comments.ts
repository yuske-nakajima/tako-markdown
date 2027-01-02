import type { Anchor } from "../../anchor.js";
import type { OutgoingMessage } from "../../chat.js";
import type {
  CommentedFile,
  CommentsView,
  CommentView,
  ThreadView,
  Upload,
} from "../../comments.js";
import type { OpenedDocument } from "../../messages.js";
import { copyText } from "../copy.js";
import { messages } from "../language.js";
import { hasSize } from "../visible.js";
import { type Composer, createComposer } from "./composer.js";
import { Conversation } from "./conversation.js";
import { button, element } from "./dom.js";
import { menuButton } from "./menu.js";
import { reasonOf, request } from "./request.js";
import { openReviewDialog, type ReviewDialog } from "./review-dialog.js";

/** 書いている途中の新しいコメント。 */
interface NewComment {
  anchor: Anchor | null;
  composer: Composer;
}

/** コマンドが止まったことや、考えている時間が過ぎたことは、保存の変化では知らされない。 */
const REFRESH_MS = 15_000;

/** 会話に送る文と、その中のコメント。 */
interface Outgoing extends OutgoingMessage {
  thread: string;
  comment: string;
  /** 待っているコマンドが受け取るので、送らなくてよいか。 */
  reviewing: boolean;
}

const EMPTY: CommentsView = {
  path: null,
  threads: [],
  review: null,
  files: [],
};

export interface CommentsHost {
  document(): OpenedDocument | null;
  setThreads(
    threads: Array<{ id: string; anchor: Anchor }>,
    active: string | null,
  ): void;
  showThread(id: string): void;
  openFile(path: string): void;
  openLink(href: string): void;
  notice(text: string): void;
  /** コメントのある文書の一覧が変わったとき。 */
  onFiles(files: CommentedFile[]): void;
  onOpen(): void;
  /** 出している文書の、会話を始めたことのあるフォルダーが変わったとき。 */
  onFolder(path: string, folder: string | null): void;
}

/** スレッドの表示。書きかけの返信を残すため、更新のたびに作り直すのは中身だけにする。 */
interface Card {
  root: HTMLElement;
  body: HTMLElement;
  /** 最後に描いた中身。同じなら描き直さない。 */
  drawn: string;
}

const clientName = (review: { client: string | null }) =>
  review.client === "claude"
    ? "Claude"
    : review.client === "codex"
      ? "Codex"
      : messages.agent;

const time = new Intl.DateTimeFormat(undefined, {
  dateStyle: "short",
  timeStyle: "short",
});

/** 文書へのコメントを並べ、書いたコメントをエージェントに渡す欄。 */
export class CommentsPanel {
  #view = EMPTY;
  #shownId: string | null = null;
  #active: string | null = null;
  /** 文書の中で文章が見つかったスレッド。文書に出てくる順。届くまでは null。 */
  #placed: string[] | null = null;
  #draft: NewComment | null = null;
  #stale: ReturnType<typeof setTimeout> | undefined;
  #showsResolved = false;
  readonly #cards = new Map<string, Card>();
  /** 会話に送っている途中の、スレッドごとのコメントの数。 */
  readonly #sending = new Map<string, number>();
  /** 開いてから届いた、未読だった返事のスレッド。 */
  readonly #fresh = new Set<string>();
  #latest = 0;

  readonly #root: HTMLElement;
  readonly #toggle: HTMLButtonElement;
  readonly #host: CommentsHost;
  readonly #review = element("div", { className: "review", hidden: true });
  readonly #compose = element("div", { className: "compose", hidden: true });
  readonly #list = element("div", { className: "threads" });
  readonly #foot = element("div", { className: "foot" });
  /** 見出しと会話の様子の間の、スクロールする部分。 */
  readonly #body = element("div", { className: "body" });
  readonly #conversation: Conversation;
  #reviewDialog: (ReviewDialog & { document: string }) | null = null;
  readonly #seen: IntersectionObserver;

  constructor(
    root: HTMLElement,
    toggle: HTMLButtonElement,
    host: CommentsHost,
  ) {
    this.#root = root;
    this.#toggle = toggle;
    this.#host = host;
    this.#conversation = new Conversation({
      notice: (text) => host.notice(text),
      fail: (error) => this.#fail(error),
      onFolder: (path, folder) => host.onFolder(path, folder),
    });
    this.#seen = new IntersectionObserver((entries) => {
      if (entries.some(({ isIntersecting }) => isIntersecting))
        this.#markSeen();
    });
    root.setAttribute("aria-label", messages.comments);
    root.append(
      element(
        "div",
        { className: "head" },
        element("strong", {}, messages.comments),
        button("＋", () => this.start(null), {
          name: messages.commentDocument,
        }),
        menuButton(messages.commentsMenu, () => [
          {
            label: `${messages.askReview}…`,
            onSelect: () => this.#askReview(),
            disabled: this.#host.document() === null,
          },
        ]),
        button("×", () => this.setOpen(false), {
          name: messages.closeComments,
        }),
      ),
      this.#body,
      this.#conversation.status,
    );
    this.#body.append(this.#review, this.#compose, this.#list, this.#foot);
    root.addEventListener("click", (event) => {
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>(".reply a[href]")
          : null;
      if (!link) return;
      event.preventDefault();
      host.openLink(link.href);
    });
    toggle.addEventListener("click", () => this.setOpen(root.hidden === true));
    this.#drawToggle();
  }

  setOpen(open: boolean): void {
    this.#root.hidden = !open;
    if (open) {
      this.#host.onOpen();
      // 文書が消えたことは、保存の変化では知らされない
      this.#run(() => this.refresh());
    }
    if (!open) {
      this.#fresh.clear();
      this.#setActive(null);
    }
    this.#draw();
  }

  refreshConversation(): Promise<void> {
    return this.#conversation.refresh();
  }

  /** 出している文書のコメントを読み直す。 */
  async refresh(): Promise<void> {
    this.#latest += 1;
    const current = this.#latest;
    const id = this.#host.document()?.id ?? null;
    if (id !== this.#shownId) {
      this.#shownId = id;
      this.#view = { ...EMPTY, files: this.#view.files };
      this.#placed = null;
      this.#active = null;
      this.#draft = null;
      this.#fresh.clear();
      this.#draw();
      this.#run(() => this.#conversation.show(this.#host.document()));
    }
    const view = await request<CommentsView>(
      `/comments${id === null ? "" : `?document=${encodeURIComponent(id)}`}`,
    );
    if (current !== this.#latest) return;
    this.#view = view;
    clearTimeout(this.#stale);
    if (view.files.some(({ reviewing, thinking }) => reviewing || thinking))
      this.#stale = setTimeout(() => {
        void this.refresh().catch(() => {});
      }, REFRESH_MS);
    this.#draw();
    this.#sendThreads();
    this.#host.onFiles(view.files);
    if (this.#reviewDialog?.document === id)
      this.#reviewDialog.update(view.review && clientName(view.review));
  }

  setPlaced(ids: string[]): void {
    if (JSON.stringify(ids) === JSON.stringify(this.#placed)) return;
    this.#placed = ids;
    this.#draw();
  }

  /** 新しいコメントを書き始める。anchor が null なら、文書の全体へのもの。 */
  start(anchor: Anchor | null): void {
    const document = this.#host.document();
    if (!document) return;
    this.#setActive(null);
    const composer = createComposer({
      key: `new:${document.path}`,
      placeholder: messages.commentPlaceholder,
      onSubmit: (text, images) =>
        this.#create(document.id, draft, text, images),
      onError: (error) => this.#fail(error),
      onNotice: (text) => this.#host.notice(text),
      onCancel: () => {
        this.#draft = null;
        this.#draw();
      },
    });
    const draft: NewComment = { anchor, composer };
    this.#draft = draft;
    this.#compose.replaceChildren(
      element("blockquote", {}, anchor?.exact.trim() ?? messages.wholeDocument),
      composer.form,
    );
    this.setOpen(true);
    composer.focus();
  }

  openThread(id: string): void {
    // 解決済みのスレッドは、選んでいるときだけ描かれる
    this.#setActive(id);
    this.setOpen(true);
    this.#cards
      .get(id)
      ?.root.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  #fail(error: unknown): void {
    // コメントの誤りは、直せるように理由をそのまま出す
    this.#host.notice(
      (error as { code?: string }).code === "comment"
        ? (error as Error).message
        : reasonOf(error),
    );
  }

  /** 失敗を知らせる操作を始める。 */
  #run(work: () => Promise<unknown>): void {
    void work().catch((error) => this.#fail(error));
  }

  async #create(
    document: string,
    draft: NewComment,
    text: string,
    images: Upload[],
  ): Promise<void> {
    const sent = await request<Outgoing>("/comments/create", {
      document,
      anchor: draft.anchor,
      text,
      images,
    });
    // 送る間に、次のコメントを書き始めていることがある
    if (this.#draft === draft) {
      this.#draft = null;
      this.#active = sent.thread;
    }
    this.#afterWriting(sent);
  }

  async #reply(thread: string, text: string, images: Upload[]): Promise<void> {
    this.#afterWriting(
      await request<Outgoing>("/comments/reply", { thread, text, images }),
    );
  }

  /** 待っているコマンドがなければ、tako の会話に送る。 */
  #afterWriting(sent: Outgoing): void {
    if (!sent.reviewing) this.#run(() => this.#deliver(sent));
    this.#run(() => this.refresh());
  }

  async #deliver(outgoing: Outgoing): Promise<void> {
    const { thread, comment } = outgoing;
    // 利用者の操作の直後しか送れないので、前の返事を待たずに送る
    const count = (change: number) => {
      const left = (this.#sending.get(thread) ?? 0) + change;
      if (left > 0) this.#sending.set(thread, left);
      else this.#sending.delete(thread);
      this.#draw();
    };
    count(1);
    try {
      if (await this.#conversation.send(outgoing))
        await request("/comments/delivered", { thread, comment });
    } finally {
      count(-1);
    }
    await this.refresh();
  }

  #outgoing(thread: string): Promise<Outgoing> {
    return request<Outgoing>("/comments/message", { thread });
  }

  #copy(text: string, done: string): boolean {
    const copied = copyText(text);
    this.#host.notice(copied ? done : messages.copyFailed);
    return copied;
  }

  #askReview(): void {
    const current = this.#host.document();
    if (!current) return;
    const { review } = this.#view;
    const dialog = openReviewDialog({
      connected: review && clientName(review),
      copy: async (client) => {
        try {
          const { text } = await request<{ text: string }>(
            "/comments/request",
            { document: current.id, client },
          );
          return this.#copy(text, messages.requestCopied);
        } catch (error) {
          this.#fail(error);
          return false;
        }
      },
      onClose: () => {
        this.#reviewDialog = null;
      },
    });
    this.#reviewDialog = { ...dialog, document: current.id };
  }

  #setActive(id: string | null): void {
    if (this.#active === id) return;
    this.#active = id;
    for (const [key, { root }] of this.#cards)
      root.toggleAttribute("data-active", key === id);
    this.#sendThreads();
  }

  #sendThreads(): void {
    this.#host.setThreads(
      this.#view.threads.flatMap(({ id, anchor, detached, resolved }) =>
        anchor && !detached && (!resolved || id === this.#active)
          ? [{ id, anchor }]
          : [],
      ),
      this.#active,
    );
  }

  /** 見えている未読の返事を、見たものとして覚える。 */
  #markSeen(): void {
    if (this.#root.hidden || document.hidden || !hasSize(this.#root)) return;
    const box = this.#body.getBoundingClientRect();
    for (const { id, unread } of this.#view.threads) {
      if (!unread) continue;
      const rect = this.#cards.get(id)?.root.getBoundingClientRect();
      if (!rect?.width || rect.top > box.bottom || rect.bottom < box.top)
        continue;
      this.#fresh.add(id);
      this.#run(() => request("/comments/see", { thread: id }));
    }
  }

  #drawToggle(): void {
    const { threads, files } = this.#view;
    const open = threads.filter(({ resolved }) => !resolved).length;
    const unread = files.reduce((sum, file) => sum + file.unread, 0);
    this.#toggle.replaceChildren("💬", open > 0 ? ` ${open}` : "");
    this.#toggle.toggleAttribute("data-unread", unread > 0);
    this.#toggle.setAttribute("aria-pressed", String(!this.#root.hidden));
    const name =
      unread > 0
        ? `${messages.comments} (${messages.unread} ${unread})`
        : messages.comments;
    this.#toggle.title = name;
    this.#toggle.setAttribute("aria-label", name);
  }

  #draw(): void {
    this.#drawToggle();
    if (this.#root.hidden) return;
    this.#drawReview();
    this.#compose.hidden = this.#draft === null;
    this.#drawThreads();
    this.#drawFoot();
    this.#markSeen();
  }

  #drawReview(): void {
    const { review } = this.#view;
    this.#review.hidden = review === null;
    if (!review) return;
    this.#review.replaceChildren(
      element("span", {}, `${clientName(review)} ${messages.reviewing}`),
      button(messages.finishReview, () =>
        this.#run(async () => {
          await request("/comments/finish", { review: review.id });
          await this.refresh();
        }),
      ),
    );
  }

  /** 文書の全体、文書に出てくる順、見つからないものの順に並べる。 */
  #sorted(): ThreadView[] {
    const rank = (thread: ThreadView) => {
      if (!thread.anchor) return -1;
      const at = this.#placed?.indexOf(thread.id) ?? -1;
      return at < 0 ? Number.MAX_SAFE_INTEGER : at;
    };
    return this.#view.threads
      .filter(
        ({ id, resolved }) =>
          !resolved || this.#showsResolved || id === this.#active,
      )
      .sort((a, b) => rank(a) - rank(b));
  }

  #drawThreads(): void {
    const threads = this.#sorted();
    const known = new Set(this.#view.threads.map(({ id }) => id));
    for (const [id, card] of this.#cards)
      if (!known.has(id)) {
        this.#seen.unobserve(card.root);
        this.#cards.delete(id);
      }
    const cards = threads.map((thread) => this.#drawCard(thread).root);
    // 書いている途中の欄を置き直すと、変換中の文字が確定してしまう
    if (
      cards.length !== this.#list.children.length ||
      cards.some((card, index) => this.#list.children[index] !== card)
    )
      this.#list.replaceChildren(...cards);
  }

  #drawCard(thread: ThreadView): Card {
    const { id } = thread;
    const card = this.#cards.get(id) ?? this.#createCard(id);
    const isMissing =
      thread.detached ||
      (thread.anchor !== null &&
        !thread.resolved &&
        this.#placed !== null &&
        !this.#placed.includes(id));
    const drawn = JSON.stringify([
      thread,
      isMissing,
      this.#sending.has(id),
      this.#view.review !== null,
    ]);
    card.root.toggleAttribute("data-active", id === this.#active);
    card.root.toggleAttribute("data-resolved", thread.resolved);
    card.root.toggleAttribute(
      "data-unread",
      thread.unread || this.#fresh.has(id),
    );
    if (card.drawn === drawn) return card;
    card.drawn = drawn;
    const quote = button(
      thread.anchor?.exact.trim() ?? messages.wholeDocument,
      () => {
        this.#setActive(id);
        if (thread.anchor) this.#host.showThread(id);
      },
      { className: "quote" },
    );
    card.body.replaceChildren(
      element(
        "div",
        { className: "about" },
        quote,
        button(
          thread.resolved ? "↺" : "✓",
          () =>
            this.#run(async () => {
              await request("/comments/resolve", {
                thread: id,
                resolved: !thread.resolved,
              });
              if (!thread.resolved) this.#setActive(null);
              await this.refresh();
            }),
          { name: thread.resolved ? messages.reopen : messages.resolve },
        ),
      ),
      ...(isMissing
        ? [element("p", { className: "missing" }, messages.missingPassage)]
        : []),
      ...thread.comments.map((comment) => this.#drawComment(comment)),
      ...this.#drawDelivery(thread),
    );
    return card;
  }

  #createCard(id: string): Card {
    const body = element("div");
    const composer = createComposer({
      key: `reply:${id}`,
      placeholder: messages.replyPlaceholder,
      onSubmit: (text, images) => this.#reply(id, text, images),
      onError: (error) => this.#fail(error),
      onNotice: (text) => this.#host.notice(text),
    });
    const root = element("article", {}, body, composer.form);
    // マウスでは、押し終わってから選ぶ。押した瞬間に選ぶと、ほかの返信欄が閉じて位置がずれ、クリックが外れる
    root.addEventListener("click", () => this.#setActive(id));
    root.addEventListener("focusin", ({ target }) => {
      if (target instanceof Element && target.matches(":focus-visible"))
        this.#setActive(id);
    });
    const card = { root, body, drawn: "" };
    this.#cards.set(id, card);
    this.#seen.observe(root);
    return card;
  }

  #drawComment(comment: CommentView): HTMLElement {
    const text = element("div", { className: "text" });
    if (comment.html === null) text.textContent = comment.text;
    else {
      // サーバーが、返事の中の HTML を文字にし、リンクと画像を絞ってから描いたもの
      text.innerHTML = comment.html;
      text.classList.add("reply");
    }
    return element(
      "section",
      { className: comment.author },
      element(
        "header",
        {},
        element(
          "strong",
          {},
          comment.author === "user" ? messages.you : clientName(comment),
        ),
        element("time", {}, time.format(comment.createdAt)),
      ),
      text,
      ...comment.images.map(({ name, file }) => {
        const image = element("img", { title: name });
        image.alt = name;
        image.src = `/comment-images/${encodeURIComponent(file)}`;
        return image;
      }),
    );
  }

  /** 最後のコメントが、エージェントに届いたか。届いていなければ、送り直す手段を出す。 */
  #drawDelivery({ id, delivery }: ThreadView): HTMLElement[] {
    if (delivery === null) return [];
    const isSending = this.#sending.has(id);
    const isWaiting = delivery === "waiting";
    const label = isSending
      ? messages.sending
      : !isWaiting
        ? messages[delivery]
        : this.#view.review
          ? messages.waitingReview
          : messages.unsent;
    // 会話が中断されると、渡したコメントも読まれないことがある
    const canSend = !isSending && !this.#view.review;
    return [
      element(
        "div",
        { className: "delivery" },
        element("span", {}, label),
        canSend &&
          button(isWaiting ? messages.sendToChat : messages.sendAgain, () =>
            this.#run(async () => this.#deliver(await this.#outgoing(id))),
          ),
        canSend &&
          button(messages.copyMessage, () =>
            this.#run(async () =>
              this.#copy(
                (await this.#outgoing(id)).message,
                messages.messageCopied,
              ),
            ),
          ),
      ),
    ];
  }

  #drawFoot(): void {
    const { threads, files } = this.#view;
    const current = this.#host.document();
    const resolved = threads.filter((thread) => thread.resolved).length;
    const others = files.filter(({ reviewing, open }) => open > 0 || reviewing);
    const parts: HTMLElement[] = [];
    if (threads.length === 0 && !this.#draft && current)
      parts.push(element("p", { className: "hint" }, messages.noComments));
    if (resolved > 0) {
      const box = element("input");
      box.type = "checkbox";
      box.checked = this.#showsResolved;
      box.addEventListener("change", () => {
        this.#showsResolved = box.checked;
        this.#draw();
      });
      parts.push(
        element("label", {}, box, `${messages.showResolved} (${resolved})`),
      );
    }
    const listed = others.filter(({ path }) => path !== this.#view.path);
    if (listed.length > 0)
      parts.push(
        element("strong", {}, messages.otherFiles),
        element(
          "ul",
          {},
          ...listed.map((file) =>
            element(
              "li",
              { title: file.path },
              this.#drawFile(file),
              // 開けないので、スレッドを 1 つずつは片付けられない
              file.missing &&
                button(
                  "✓",
                  () =>
                    this.#run(async () => {
                      await request("/comments/resolve-file", {
                        path: file.path,
                      });
                      await this.refresh();
                    }),
                  { name: messages.resolveFile },
                ),
            ),
          ),
        ),
      );
    this.#foot.replaceChildren(...parts);
  }

  #drawFile(file: CommentedFile): HTMLButtonElement {
    const opened = button(
      file.name,
      () => {
        this.#host.openFile(file.path);
        // 消えていたら、片付ける操作を出す
        this.#run(() => this.refresh());
      },
      { className: "file" },
    );
    opened.append(
      element("span", {}, String(file.open)),
      file.thinking ? element("span", {}, messages.thinking) : "",
      file.missing ? element("span", {}, messages.gone) : "",
    );
    opened.toggleAttribute("data-unread", file.unread > 0);
    return opened;
  }
}
