import {
  formatTakoReference,
  TAKO_REFERENCE_LIMIT,
  type TakoSelection,
} from "@yuske-nakajima/tako-plugin-kit";
import type { OpenedDocument } from "../../messages.js";
import type { Selected } from "../../quote.js";
import { messages } from "../language.js";

const PLUGIN = "markdown";
/** 行のわからない文章を、札で見分けるための長さ。 */
const EXCERPT = 30;

function excerptOf(text: string): string {
  const characters = [...text.trim().replace(/\s+/g, " ")];
  return characters.length > EXCERPT
    ? `${characters.slice(0, EXCERPT).join("")}…`
    : characters.join("");
}

/** 文書か、その中で選んだ文章を、Claude が同じ場所を開ける形にする。 */
export function selectionOf(
  { name, path, kind }: OpenedDocument,
  selected: Selected | null,
): TakoSelection {
  // 行がわかるのは、このプラグインが描く Markdown だけ
  const lines = kind === "markdown" ? (selected?.lines ?? null) : null;
  const headings = selected?.headings ?? [];
  const entries = Object.entries({
    path,
    ...(lines
      ? {
          lines:
            lines.end > lines.start
              ? `${lines.start}-${lines.end}`
              : `${lines.start}`,
        }
      : {}),
    ...(headings.length > 0 ? { heading: headings.join(" > ") } : {}),
  });
  // 長すぎる属性が 1 つでもあると、tako は全体を受け取らない
  const fits = ([, value]: [string, string]) =>
    value.length <= TAKO_REFERENCE_LIMIT.attribute;
  const moved = entries.filter((entry) => !fits(entry));
  const part = lines
    ? messages.lines(lines.start, lines.end)
    : selected && messages.excerpt(excerptOf(selected.text));
  return {
    label: [name, ...(part ? [part] : [])]
      .join(" ")
      .slice(0, TAKO_REFERENCE_LIMIT.label),
    attributes: {
      ...Object.fromEntries(entries.filter(fits)),
      ...(moved.length > 0
        ? { overflow: moved.map(([key]) => key).join(" ") }
        : {}),
    },
    text: [
      // 値の改行で別の項目を作らせないよう、JSON で書く
      ...moved.map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
      ...(selected ? [selected.text.trim()] : []),
    ].join("\n"),
  };
}

/** どこのものかを示す印で囲んだ、コピーする文。 */
export function markOf({ attributes, text }: TakoSelection): string {
  return formatTakoReference({ plugin: PLUGIN, attributes, text });
}
