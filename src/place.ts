/** 文書の中の場所。どれも省くと、文書の先頭を表す。 */
export interface Place {
  /** 元の文の行。1 から数える。end は最後の行を含む。Markdown だけで使える。 */
  line?: { start: number; end: number };
  /** 見出しの文。書き方の違う候補を、先に試すものから並べる。 */
  heading?: string[];
  /** 引用した文章。書き方の違う候補を、先に試すものから並べる。 */
  quote?: string[];
  /** リンクの # より後ろ。要素の id。 */
  fragment?: string;
}

/** 指し示しの対象。Claude が JSON か、ファイルの絶対パスで渡す。 */
export interface Target {
  path: string;
  line?: { start: number; end: number };
  heading?: string;
  quote?: string;
}

const KEYS = ["path", "line", "endLine", "heading", "quote"];

function lineNumber(value: unknown, name: string): number {
  if (!Number.isInteger(value) || (value as number) < 1)
    throw new Error(`${name} には 1 以上の整数を指定してください`);
  return value as number;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`${name} には空でない文字列を指定してください`);
  return value;
}

/** @throws 対象の形が違うとき */
export function parseTarget(value: string): Target {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return { path: text(trimmed, "path") };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("対象を JSON として読めません");
  }
  const fields = parsed as Record<string, unknown>;
  const unknown = Object.keys(fields).find((key) => !KEYS.includes(key));
  if (unknown !== undefined)
    throw new Error(`対象に ${unknown} は指定できません`);
  const target: Target = { path: text(fields.path, "path") };
  if (fields.line !== undefined) {
    const start = lineNumber(fields.line, "line");
    const end =
      fields.endLine === undefined
        ? start
        : lineNumber(fields.endLine, "endLine");
    if (end < start) throw new Error("endLine は line 以上にしてください");
    target.line = { start, end };
  } else if (fields.endLine !== undefined)
    throw new Error("endLine は line と一緒に指定してください");
  if (fields.heading !== undefined)
    target.heading = text(fields.heading, "heading");
  if (fields.quote !== undefined) target.quote = text(fields.quote, "quote");
  return target;
}
