import type { PointingStyle, ThemeName } from "@yuske-nakajima/tako-plugin-kit";
import type { Anchor } from "../../anchor.js";
import {
  type FindStep,
  isFromDocument,
  type Layout,
  type OpenedDocument,
  type ToDocument,
} from "../../messages.js";
import type { Place } from "../../place.js";
import type { Selected } from "../../quote.js";
import { untilVisible } from "../visible.js";

/** 文書の読み込みを待つ時間。超えたら、読み終わっていなくても表示する。 */
const LOAD_WAIT_MS = 4000;
/** 指した場所の返事を待つ時間。LOAD_WAIT_MS と合わせて、tako が待つ 6 秒に収める。 */
const PLACE_WAIT_MS = 1500;
/** 枠が別のページへ移ったとき、これより長く出ていた文書だけを戻す。すぐに移る文書を戻すと、終わらない。 */
const RESTORE_AFTER_MS = 3000;

interface Loaded {
  document: OpenedDocument;
  frame: HTMLIFrameElement;
  /** 枠の中の Markdown だけが知る値。HTML の文書では空。 */
  key: string;
  top: number;
  /** 目次を出せるか。 */
  toc: boolean;
  /** 枠の中が文書のままか。フォームの送信やスクリプトで、別のページへ移ることがある。 */
  intact: boolean;
  /** 枠の中のスクリプトが動き出すと終わる。文書を読めなかったときは、理由の code を持つ誤りになる。 */
  ready: Promise<void>;
  markReady: () => void;
  markFailed: (code: string) => void;
  /** より新しいものに置き換えられたことを知らせる。 */
  replace: () => void;
  /** 出し終わると終わる。読めなかったときは誤りになる。 */
  shown: Promise<void>;
}

/** 文書の中での操作のうち、ペインが受け持つもの。 */
export interface ViewerEvents {
  onLink(from: string, href: string): void;
  /** 文書の中のリンクで、同じ文書の中を移るとき。 */
  onJump(path: string, at: string): void;
  onCloseToc(): void;
  /** @returns 書き戻したあとの revision。書けなかったときは null */
  onTask(
    id: string,
    task: { index: number; checked: boolean; revision: string },
  ): Promise<string | null>;
  /** 出している文書が変わったとき。 */
  onShown(): void;
  onComment(anchor: Anchor): void;
  onQuote(document: OpenedDocument, selected: Selected): void;
  /** 利用者が文章を選んだか、選択を外した。描き直して消えたときも、null で呼ぶ。 */
  onSelect(document: OpenedDocument, selected: Selected | null): void;
  onOpenThread(id: string): void;
  /** 文章が見つかったコメントを、文書に出てくる順に受け取る。 */
  onThreadsPlaced(ids: string[]): void;
  onFound(result: { current: number; total: number }): void;
  onOpenFind(): void;
}

const after = (delay: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, delay));

/**
 * 文書を、オリジンを持たない枠に出す。
 * 開くたびに枠を作り直す。枠の行き先を書き換えると、ブラウザーの戻る操作の履歴に残る。
 */
export class Viewer {
  #shown: Loaded | null = null;
  #loading: Loaded | null = null;
  #theme: ThemeName | null = null;
  #layout: Layout | null = null;
  #nextId = 1;
  readonly #waiting = new Map<number, (found: boolean) => void>();
  readonly #container: HTMLElement;
  readonly #events: ViewerEvents;

  constructor(container: HTMLElement, events: ViewerEvents) {
    this.#container = container;
    this.#events = events;
    window.addEventListener("message", (event) => this.#receive(event));
  }

  get document(): OpenedDocument | null {
    return (this.#loading ?? this.#shown)?.document ?? null;
  }

  /** 出している文書と、読んでいる位置。 */
  get reading(): { path: string; top: number } | null {
    return this.#shown
      ? { path: this.#shown.document.path, top: this.#shown.top }
      : null;
  }

  /**
   * 出している文書の中で、戻る・進むで来た場所へ移る。終わると、reading が移った先の位置になる。
   * @throws 文書が返事をしないとき
   */
  async returnTo(
    document: OpenedDocument,
    at: string,
    top: number | null,
  ): Promise<void> {
    await this.#ask(document, (id) => ({
      type: "tako-markdown:return",
      id,
      at,
      top,
    }));
  }

  /** 画面が出るまで待つ。tako は、前に出していないペインを大きさのない状態で隠す。 */
  visible(): Promise<void> {
    return untilVisible(this.#container);
  }

  setTheme(theme: ThemeName): void {
    this.#theme = theme;
    for (const loaded of [this.#shown, this.#loading])
      if (loaded) this.#send(loaded, { type: "tako-markdown:theme", theme });
  }

  setLayout(layout: Layout): void {
    this.#layout = layout;
    for (const loaded of [this.#shown, this.#loading])
      if (loaded) this.#send(loaded, { type: "tako-markdown:layout", layout });
  }

  /** 出している文書に、コメントの印を付ける。 */
  setThreads(
    threads: Array<{ id: string; anchor: Anchor }>,
    active: string | null,
  ): void {
    if (this.#shown)
      this.#send(this.#shown, {
        type: "tako-markdown:threads",
        threads,
        active,
      });
  }

  showThread(id: string): void {
    if (this.#shown)
      this.#send(this.#shown, { type: "tako-markdown:show-thread", id });
  }

  /** 出している文書の中で、文字を探す。 */
  find(query: string, to: FindStep): void {
    const shown = this.#shown;
    // 読めなかった文書では、探さない
    void shown?.ready.then(
      () => this.#send(shown, { type: "tako-markdown:find", query, to }),
      () => {},
    );
  }

  /** 出している文書が、目次を出せるか。 */
  get hasToc(): boolean {
    return this.#shown?.toc ?? false;
  }

  /**
   * 文書を出す。同じ文書を読み直すときは、読んでいた位置を保つ。
   * @param from 別の文書を出すときの、最初の位置
   * @throws 文書を読めなかったとき。前に出していた文書を残す
   */
  show(document: OpenedDocument, from = 0): Promise<void> {
    const latest = this.#loading ?? this.#shown;
    if (
      latest?.intact &&
      latest.document.id === document.id &&
      latest.document.version === document.version
    )
      return latest.shown;
    const replaced = this.#loading;
    const top =
      this.#shown?.document.id === document.id ? this.#shown.top : from;
    const key =
      document.kind === "markdown"
        ? crypto.getRandomValues(new Uint32Array(4)).join("-")
        : "";
    const frame = this.#createFrame(document, top, key);
    let markReady = () => {};
    let markFailed = (_code: string) => {};
    const ready = new Promise<void>((resolve, reject) => {
      markReady = resolve;
      markFailed = (code) =>
        reject(Object.assign(new Error("文書を読めませんでした"), { code }));
    });
    let replace = () => {};
    const replacing = new Promise<void>((resolve) => {
      replace = resolve;
    });
    const loaded: Loaded = {
      document,
      frame,
      key,
      top,
      toc: false,
      intact: true,
      ready,
      markReady,
      markFailed,
      replace,
      shown: Promise.resolve(),
    };
    this.#loading = loaded;
    loaded.shown = this.#finish(loaded, replacing);
    this.#watchLeaving(loaded);
    this.#container.append(frame);
    replaced?.frame.remove();
    replaced?.replace();
    return loaded.shown;
  }

  #createFrame(
    document: OpenedDocument,
    top: number,
    key: string,
  ): HTMLIFrameElement {
    const frame = window.document.createElement("iframe");
    frame.title = document.name;
    // allow-same-origin を足すと、文書のスクリプトがプラグインの操作を呼べるようになる
    frame.setAttribute("sandbox", "allow-scripts allow-forms");
    const url = new URL(
      `/doc/${document.id}/${encodeURIComponent(document.name)}`,
      window.location.href,
    );
    url.searchParams.set("v", document.version);
    if (this.#theme) url.searchParams.set("theme", this.#theme);
    if (top > 0) url.searchParams.set("top", String(Math.round(top)));
    // # の後ろは、枠が別のページへ移っても、移った先に伝わらない
    url.hash = key;
    frame.src = url.href;
    frame.className = "loading";
    return frame;
  }

  async #finish(loaded: Loaded, replacing: Promise<void>): Promise<void> {
    try {
      await Promise.race([loaded.ready, after(LOAD_WAIT_MS), replacing]);
    } catch (error) {
      if (this.#loading === loaded) {
        this.#loading = null;
        loaded.frame.remove();
        throw error;
      }
    }
    if (this.#loading !== loaded) {
      // 待つ間に同じ文書の新しい版を開いていたら、そちらが出るまで待つ
      const newer = this.#loading ?? this.#shown;
      if (newer && newer !== loaded && newer.document.id === loaded.document.id)
        await newer.shown;
      return;
    }
    const before = this.#shown?.document;
    this.#shown?.frame.remove();
    this.#shown = loaded;
    if (before?.id === loaded.document.id)
      this.#events.onSelect(loaded.document, null);
    this.#loading = null;
    loaded.frame.className = "";
    // 読み込みの途中で明暗が変わっていても合わせる
    if (this.#theme)
      this.#send(loaded, { type: "tako-markdown:theme", theme: this.#theme });
    this.#events.onShown();
  }

  /** 枠の 2 回目の読み込みで、文書が別のページへ移ったことを知る。 */
  #watchLeaving(loaded: Loaded): void {
    let loadedAt: number | null = null;
    loaded.frame.addEventListener("load", () => {
      if (loadedAt === null) {
        loadedAt = performance.now();
        return;
      }
      loaded.intact = false;
      if (
        this.#shown === loaded &&
        !this.#loading &&
        performance.now() - loadedAt > RESTORE_AFTER_MS
      )
        void this.show(loaded.document).catch(() => {});
    });
  }

  /**
   * 出している文書の中の場所へ移り、highlight があれば光らせる。
   * @returns 場所があったか
   * @throws 文書が返事をしないとき。場所がないのとは区別する
   */
  place(
    document: OpenedDocument,
    place: Place,
    highlight: {
      style: PointingStyle;
      message: string | null;
      reducedMotion: boolean;
    } | null,
  ): Promise<boolean> {
    return this.#ask(document, (id) => ({
      type: "tako-markdown:place",
      id,
      place,
      highlight,
    }));
  }

  /** 出している文書に場所を伝え、移り終えた返事を待つ。 */
  async #ask(
    document: OpenedDocument,
    message: (id: number) => ToDocument,
  ): Promise<boolean> {
    const shown = this.#shown;
    if (shown?.document.id !== document.id)
      throw new Error("ほかの文書に変わりました");
    const id = this.#nextId;
    this.#nextId += 1;
    const placed = new Promise<boolean>((resolve) => {
      this.#waiting.set(id, resolve);
    });
    const answer = shown.ready.then(() => {
      this.#send(shown, message(id));
      return placed;
    });
    try {
      const found = await Promise.race([answer, after(PLACE_WAIT_MS)]);
      if (found === undefined) throw new Error("文書が返事をしません");
      return found;
    } finally {
      this.#waiting.delete(id);
    }
  }

  #send(loaded: Loaded, message: ToDocument): void {
    // 枠はオリジンを持たないので、送り先を指定できない
    loaded.frame.contentWindow?.postMessage(message, "*");
  }

  /**
   * 届いた選択が、利用者のものか。
   * 長く引きずると、選び終わる前に操作の直後ではなくなる。Markdown では、文書のスクリプトが動かないので、
   * 枠が別のページへ移っていないことだけを確かめる。
   * HTML の文書のスクリプトは選択を偽れるので、ペインのボタンではなく、文書の中を操作した直後だけ受ける。
   */
  #isChosen(loaded: Loaded, key: string): boolean {
    return loaded.document.kind === "markdown"
      ? key === loaded.key
      : navigator.userActivation.isActive &&
          window.document.activeElement === loaded.frame;
  }

  #receive(event: MessageEvent): void {
    const from = [this.#shown, this.#loading].find(
      (loaded) => loaded && loaded.frame.contentWindow === event.source,
    );
    if (!from || !isFromDocument(event.data)) return;
    const message = event.data;
    switch (message.type) {
      case "tako-markdown:ready":
        from.toc = message.toc;
        if (this.#layout)
          this.#send(from, {
            type: "tako-markdown:layout",
            layout: this.#layout,
          });
        from.markReady();
        this.#events.onShown();
        break;
      case "tako-markdown:failed":
        from.markFailed(message.code);
        break;
      case "tako-markdown:scroll":
        from.top = message.top;
        break;
      case "tako-markdown:link":
        // 文書のスクリプトも同じ知らせを送れるので、利用者が押した直後だけ受ける
        if (navigator.userActivation.isActive)
          this.#events.onLink(from.document.id, message.href);
        break;
      case "tako-markdown:jump":
        if (from === this.#shown && navigator.userActivation.isActive)
          this.#events.onJump(from.document.path, message.at);
        break;
      case "tako-markdown:comment":
        if (from === this.#shown && navigator.userActivation.isActive)
          this.#events.onComment(message.anchor);
        break;
      case "tako-markdown:quote":
        if (from === this.#shown && navigator.userActivation.isActive)
          this.#events.onQuote(from.document, message.selected);
        break;
      case "tako-markdown:selection":
        // 受け取れない選択でも、前に選んだ文章はもう選ばれていない
        if (from === this.#shown)
          this.#events.onSelect(
            from.document,
            this.#isChosen(from, message.key) ? message.selected : null,
          );
        break;
      case "tako-markdown:open-thread":
        if (from === this.#shown && navigator.userActivation.isActive)
          this.#events.onOpenThread(message.id);
        break;
      case "tako-markdown:threads-placed":
        if (from === this.#shown) this.#events.onThreadsPlaced(message.ids);
        break;
      case "tako-markdown:found":
        if (from === this.#shown) this.#events.onFound(message);
        break;
      case "tako-markdown:open-find":
        if (navigator.userActivation.isActive) this.#events.onOpenFind();
        break;
      case "tako-markdown:close-toc":
        if (navigator.userActivation.isActive) this.#events.onCloseToc();
        break;
      case "tako-markdown:task":
        // HTML の文書のスクリプトから、ファイルを変えさせない
        if (
          from.document.kind === "markdown" &&
          from.intact &&
          navigator.userActivation.isActive
        )
          void this.#events
            .onTask(from.document.id, message)
            .then((revision) =>
              this.#send(from, { type: "tako-markdown:task-saved", revision }),
            );
        else
          this.#send(from, {
            type: "tako-markdown:task-saved",
            revision: null,
          });
        break;
      case "tako-markdown:placed":
        this.#waiting.get(message.id)?.(message.found);
        break;
    }
  }
}
