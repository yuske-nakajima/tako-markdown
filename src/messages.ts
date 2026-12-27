import type { PointingStyle, ThemeName } from "@yuske-nakajima/tako-plugin-kit";
import { type Anchor, isAnchor } from "./anchor.js";
import type { Place } from "./place.js";

/** サーバーがペインに渡す、開いた文書。 */
export interface OpenedDocument {
  id: string;
  name: string;
  path: string;
  kind: "markdown" | "html";
  /** ファイルの中身が変わると変わる値。 */
  version: string;
}

/** どの Markdown にも同じように使う、見せ方の設定。 */
export interface Layout {
  /** 文の幅を広げず、読みやすい幅に収めるか。 */
  readable: boolean;
  toc: boolean;
}

/** ペインから、文書の枠の中へ送るもの。 */
export type ToDocument =
  | { type: "tako-markdown:theme"; theme: ThemeName }
  | { type: "tako-markdown:layout"; layout: Layout }
  /** 書き戻したあとの revision。書けなかったときは null。 */
  | { type: "tako-markdown:task-saved"; revision: string | null }
  /** 文書に印を付けるコメント。active は、選ばれているもの。 */
  | {
      type: "tako-markdown:threads";
      threads: Array<{ id: string; anchor: Anchor }>;
      active: string | null;
    }
  | { type: "tako-markdown:show-thread"; id: string }
  | {
      type: "tako-markdown:place";
      id: number;
      place: Place;
      /** なければ、場所まで移るだけにする。 */
      highlight: {
        style: PointingStyle;
        message: string | null;
        reducedMotion: boolean;
      } | null;
    };

/** 文書の枠の中から、ペインへ送るもの。文書は信頼できないので、受け取る側で形を確かめる。 */
export type FromDocument =
  | { type: "tako-markdown:ready"; toc: boolean }
  | { type: "tako-markdown:close-toc" }
  | {
      type: "tako-markdown:task";
      index: number;
      checked: boolean;
      revision: string;
    }
  | { type: "tako-markdown:failed"; code: string }
  | { type: "tako-markdown:scroll"; top: number }
  | { type: "tako-markdown:link"; href: string }
  /** 選んだ文章へのコメントを書き始める。 */
  | { type: "tako-markdown:comment"; anchor: Anchor }
  | { type: "tako-markdown:open-thread"; id: string }
  /** 文章が見つかったコメントを、文書に出てくる順に並べたもの。 */
  | { type: "tako-markdown:threads-placed"; ids: string[] }
  | { type: "tako-markdown:placed"; id: number; found: boolean };

export function isFromDocument(value: unknown): value is FromDocument {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case "tako-markdown:ready":
      return typeof message.toc === "boolean";
    case "tako-markdown:close-toc":
      return true;
    case "tako-markdown:task":
      return (
        Number.isInteger(message.index) &&
        typeof message.checked === "boolean" &&
        typeof message.revision === "string"
      );
    case "tako-markdown:failed":
      return typeof message.code === "string";
    case "tako-markdown:scroll":
      return Number.isFinite(message.top);
    case "tako-markdown:link":
      return typeof message.href === "string";
    case "tako-markdown:comment":
      return isAnchor(message.anchor);
    case "tako-markdown:open-thread":
      return typeof message.id === "string";
    case "tako-markdown:threads-placed":
      return (
        Array.isArray(message.ids) &&
        message.ids.every((id) => typeof id === "string")
      );
    case "tako-markdown:placed":
      return Number.isInteger(message.id) && typeof message.found === "boolean";
    default:
      return false;
  }
}
