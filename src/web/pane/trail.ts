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
  /** 利用者が選んでいない文書か。Claude が開いたものなど。 */
  pointed: boolean;
}

export interface TrailHost {
  /** 場所を tako の URL に書く。replace なら履歴を増やさない。 */
  write(location: string, replace: boolean): void;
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

/** 場所を表す文字を読む。書かれていないものは含めない。 */
export function parseStep(location: string): Partial<Step> {
  const parameters = new URLSearchParams(location);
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
  if (parameters.get("by") === "claude") step.pointed = true;
  return step;
}

/** tako が URL に書く、画面の場所の長さの上限。超えると捨てられる。 */
const LOCATION_LIMIT = 4096;

function format(values: [string, string][]): string {
  return values
    .map(([name, value]) => {
      // tako が URL に書くときにもう一度変えるので、区切りになる文字だけを変えて短く保つ
      const escaped = value.replace(/[%&+]/g, encodeURIComponent);
      return `${name}=${escaped}`;
    })
    .join("&");
}

const newKey = (): string => crypto.randomUUID().slice(0, 8);

/**
 * ペインの場所を、tako の URL と履歴に持つ。
 * 枠の中の履歴は、tako を読み直すと戻る・進むが届かなくなるので使わない。
 */
export class Trail {
  #step: Step = {
    path: null,
    at: "",
    view: "list",
    files: false,
    query: "",
    pointed: false,
  };
  /** 読んでいる場所の印。一覧だけを変えた履歴は、同じ印を持つ。 */
  #key = newKey();
  readonly #tops = new Map<string, number>();
  /** 戻る・進むで移っている途中のもの。画面の位置は、まだ移った先のものではない。 */
  #returning: symbol | null = null;
  #isMoved = false;
  readonly #host: TrailHost;

  constructor(host: TrailHost) {
    this.#host = host;
  }

  /** ペインを読み込んだときの場所から始める。 */
  start(location: string): void {
    this.#step = { ...this.#step, ...parseStep(location) };
    this.#key = new URLSearchParams(location).get("k") || this.#key;
  }

  /** 戻る・進むで場所が変わったとき。null は、場所を書いていない履歴に来たとき。 */
  receive(location: string | null): void {
    if (location === null) {
      this.#write(true);
      return;
    }
    if (location === this.#location()) return;
    this.leave();
    const from = this.#step;
    this.#step = {
      ...from,
      at: "",
      query: "",
      pointed: false,
      ...parseStep(location),
    };
    const before = this.#key;
    this.#key = new URLSearchParams(location).get("k") ?? "";
    const returning = Symbol();
    this.#returning = returning;
    void this.#host
      .onReturn(
        from,
        this.#step,
        this.#key !== before,
        this.#tops.get(this.#key) ?? null,
      )
      .finally(() => {
        if (this.#returning === returning) this.#returning = null;
      });
  }

  /** 利用者が場所を移ったか。 */
  get isMoved(): boolean {
    return this.#isMoved;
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
    this.#isMoved = true;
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
      this.#key = newKey();
    }
    this.#step = next;
    this.#write(false);
  }

  /** 履歴を増やさずに、今の場所を書き換える。 */
  amend(change: Partial<Step>): void {
    const before = this.#step;
    this.#step = { ...before, ...change };
    if (this.#step.path !== before.path) this.#key = newKey();
    this.#write(true);
  }

  #location(): string {
    const { path, at, view, files, query, pointed } = this.#step;
    const values: [string, string][] = [
      ["view", view],
      ["files", files ? "open" : "closed"],
      ["k", this.#key],
      ...(pointed ? [["by", "claude"] as [string, string]] : []),
    ];
    if (path !== null) values.unshift(["path", path]);
    // 長すぎるときに落とすものを後ろに置く
    for (const [name, value] of [
      ["at", at],
      ["q", query],
    ] as const) {
      const next: [string, string][] = [...values, [name, value]];
      const written = new URLSearchParams({ l: format(next) }).toString();
      if (value && written.length - "l=".length <= LOCATION_LIMIT)
        values.push([name, value]);
    }
    return format(values);
  }

  #write(replace: boolean): void {
    this.#host.write(this.#location(), replace);
  }
}
