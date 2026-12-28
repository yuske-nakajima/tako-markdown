import type { PaneLayout } from "../../messages.js";

/** 戻る・進むで行き来する、ペインの場所。 */
export interface Step {
  path: string | null;
  /** 文書の中のリンクで移った場所。# で始まり、なければ空。 */
  at: string;
  view: PaneLayout["view"];
  /** 幅に余裕のあるペインで、一覧を開いているか。 */
  files: boolean;
  /** すべてのファイルの検索の文字。 */
  query: string;
}

export interface TrailHost {
  /** 出している文書と、読んでいる位置。 */
  reading(): { path: string; top: number } | null;
  /**
   * 戻る・進むで移ったとき。移り終えるまで待たせる。
   * @param moved 文書の中の場所が変わったか。一覧だけが変わったときは false
   * @param top その場所を離れたときの位置。わからなければ null
   */
  onReturn(
    from: Step,
    to: Step,
    moved: boolean,
    top: number | null,
  ): Promise<void>;
}

const VIEWS: ReadonlyArray<Step["view"]> = ["list", "folders", "favorites"];

/** 今の URL が表す場所。書かれていないものは含めない。 */
export function readStep(): Partial<Step> {
  const parameters = new URLSearchParams(window.location.search);
  const step: Partial<Step> = {};
  const path = parameters.get("path");
  if (path) step.path = path;
  const at = parameters.get("at");
  if (at?.startsWith("#")) step.at = at;
  const view = VIEWS.find((name) => name === parameters.get("view"));
  if (view) step.view = view;
  const files = parameters.get("files");
  if (files) step.files = files === "open";
  const query = parameters.get("q");
  if (query) step.query = query;
  return step;
}

function urlOf({ path, at, view, files, query }: Step): string {
  const parameters = new URLSearchParams();
  if (path !== null) parameters.set("path", path);
  if (at) parameters.set("at", at);
  parameters.set("view", view);
  parameters.set("files", files ? "open" : "closed");
  if (query) parameters.set("q", query);
  return `${window.location.pathname}?${parameters}`;
}

/**
 * ペインの場所を、枠の URL と履歴に持つ。
 * 枠の履歴は tako の画面の履歴に並ぶので、ブラウザーの戻る・進むがそのまま使える。
 */
export class Trail {
  #step: Step;
  /** 読んでいる場所の印。一覧だけを変えた履歴は、同じ印を持つ。 */
  #key = crypto.randomUUID() as string;
  readonly #tops = new Map<string, number>();
  /** 戻る・進むで移っている途中のもの。画面の位置は、まだ移った先のものではない。 */
  #returning: symbol | null = null;
  readonly #host: TrailHost;

  constructor(host: TrailHost) {
    this.#host = host;
    this.#step = {
      path: null,
      at: "",
      view: "list",
      files: false,
      query: "",
      ...readStep(),
    };
    this.#write("replaceState");
    window.addEventListener("popstate", (event) => {
      this.leave();
      const from = this.#step;
      this.#step = { ...from, at: "", query: "", ...readStep() };
      const before = this.#key;
      this.#key = (event.state as { key?: string } | null)?.key ?? "";
      const returning = Symbol();
      this.#returning = returning;
      void host
        .onReturn(
          from,
          this.#step,
          this.#key !== before,
          this.#tops.get(this.#key) ?? null,
        )
        .finally(() => {
          if (this.#returning === returning) this.#returning = null;
        });
    });
  }

  get step(): Step {
    return this.#step;
  }

  /** 今の場所を離れる前に、読んでいる位置を覚える。 */
  leave(): void {
    if (this.#returning) return;
    const reading = this.#host.reading();
    if (reading && reading.path === this.#step.path)
      this.#tops.set(this.#key, reading.top);
  }

  /** 移った先を履歴に積む。同じ場所なら積まない。 */
  move(change: Partial<Step>): void {
    const next = { ...this.#step, ...change };
    const isSame = (["path", "at", "view", "files"] as const).every(
      (name) => next[name] === this.#step[name],
    );
    // 何も開いていない場所には、戻るものがない
    if (isSame || this.#step.path === null) {
      this.amend(change);
      return;
    }
    if (next.path !== this.#step.path || next.at !== this.#step.at) {
      this.leave();
      this.#returning = null;
      this.#key = crypto.randomUUID();
    }
    this.#step = next;
    this.#write("pushState");
  }

  /** 履歴を増やさずに、今の場所を書き換える。 */
  amend(change: Partial<Step>): void {
    const before = this.#step;
    this.#step = { ...before, ...change };
    if (this.#step.path !== before.path) this.#key = crypto.randomUUID();
    this.#write("replaceState");
  }

  #write(method: "pushState" | "replaceState"): void {
    try {
      window.history[method]({ key: this.#key }, "", urlOf(this.#step));
    } catch {
      // Safari は短い間に履歴を操作しすぎると SecurityError を投げる。履歴に残さずに続ける
    }
  }
}
