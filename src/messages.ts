import type { PointingStyle, ThemeName } from "@yuske-nakajima/tako-plugin-kit";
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

/** ペインから、文書の枠の中へ送るもの。 */
export type ToDocument =
  | { type: "tako-markdown:theme"; theme: ThemeName }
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
  | { type: "tako-markdown:ready" }
  | { type: "tako-markdown:failed"; code: string }
  | { type: "tako-markdown:scroll"; top: number }
  | { type: "tako-markdown:link"; href: string }
  | { type: "tako-markdown:placed"; id: number; found: boolean };

export function isFromDocument(value: unknown): value is FromDocument {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case "tako-markdown:ready":
      return true;
    case "tako-markdown:failed":
      return typeof message.code === "string";
    case "tako-markdown:scroll":
      return Number.isFinite(message.top);
    case "tako-markdown:link":
      return typeof message.href === "string";
    case "tako-markdown:placed":
      return Number.isInteger(message.id) && typeof message.found === "boolean";
    default:
      return false;
  }
}
