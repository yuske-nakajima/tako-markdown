import { Lexer, Parser, Renderer, type Token, type Tokens } from "marked";

/** 元の文の行を付ける要素。どれも、描いた結果が 1 つの開始タグで始まる。 */
const LINED = [
  "blockquote",
  "code",
  "heading",
  "hr",
  "list",
  "listitem",
  "paragraph",
  "table",
] as const;

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const countLines = (raw: string) => raw.split("\n").length - 1;

/** 字句の raw をつなぐと元の文になることを使い、ブロックごとの先頭の行を数える。 */
function collectLines(
  tokens: Token[],
  first: number,
  lines: WeakMap<object, number>,
): void {
  let line = first;
  for (const token of tokens) {
    lines.set(token, line);
    if (token.type === "blockquote")
      collectLines((token as Tokens.Blockquote).tokens, line, lines);
    if (token.type === "list") {
      let itemLine = line;
      for (const item of (token as Tokens.List).items) {
        lines.set(item, itemLine);
        collectLines(item.tokens, itemLine, lines);
        itemLine += countLines(item.raw);
      }
    }
    line += countLines(token.raw);
  }
}

/** GitHub と同じ形の、見出しの id を作る関数を返す。同じ見出しには番号を付ける。 */
function createSlugger(): (text: string) => string {
  const used = new Map<string, number>();
  return (text) => {
    const base = text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
}

/** 描いた HTML から、読む人に見える文字だけを取り出す。 */
function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/**
 * Markdown を HTML にする。ブロックには元の文の行を data-line で、見出しには id を付ける。
 * 埋め込まれた HTML はそのまま残すので、オリジンとスクリプトを持たない枠の中だけで表示すること。
 */
export function renderMarkdown(source: string): {
  html: string;
  hasDiagram: boolean;
} {
  // 先頭の BOM が残ると、最初のブロックが見出しや表と読まれない
  const tokens = new Lexer({ gfm: true }).lex(source.replace(/^\uFEFF/, ""));
  const lines = new WeakMap<object, number>();
  collectLines(tokens, 1, lines);
  const slug = createSlugger();
  let hasDiagram = false;

  const renderer = new Renderer();
  const code = renderer.code;
  renderer.code = function (token) {
    if (token.lang?.trim().toLowerCase() !== "mermaid")
      return code.call(this, token);
    hasDiagram = true;
    return `<pre class="diagram">${escapeHtml(token.text)}</pre>\n`;
  };
  renderer.heading = function ({ tokens: inline, depth }) {
    const content = this.parser.parseInline(inline);
    const id = escapeHtml(slug(visibleText(content)));
    return `<h${depth} id="${id}">${content}</h${depth}>\n`;
  };
  const html = renderer.html;
  renderer.html = function (token) {
    const content = html.call(this, token);
    const line = lines.get(token);
    // 書かれた HTML には印を付けられないので、前後をコメントで挟む
    return line === undefined
      ? content
      : `<!--line:${line}-->${content}<!--/line:${line}-->`;
  };
  for (const name of LINED) {
    const render = renderer[name] as (token: object) => string;
    (renderer[name] as (token: object) => string) = function (
      this: Renderer,
      token,
    ) {
      const html = render.call(this, token);
      const line = lines.get(token);
      return line === undefined
        ? html
        : html.replace(/^<([a-z][a-z0-9]*)/, `<$1 data-line="${line}"`);
    };
  }
  return {
    html: new Parser({ gfm: true, renderer }).parse(tokens),
    hasDiagram,
  };
}

/** Markdown の記号を含む引用から、描いたあとの文を作る。 */
export function plainText(quote: string): string {
  return visibleText(
    new Parser({ gfm: true }).parse(new Lexer({ gfm: true }).lex(quote)),
  ).trim();
}
