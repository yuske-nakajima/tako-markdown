import { Lexer, Parser, Renderer } from "marked";
import { readBlocks } from "./blocks.js";
import { codeTokens } from "./code-tokens.js";
import { escapeHtml, visibleText } from "./html.js";
import { findTasks } from "./tasks.js";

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

/**
 * Markdown を HTML にする。ブロックには元の文の行を data-line で、見出しには id を付ける。
 * 埋め込まれた HTML はそのまま残すので、オリジンとスクリプトを持たない枠の中だけで表示すること。
 */
export function renderMarkdown(source: string): {
  html: string;
  hasDiagram: boolean;
  /** チェックの印を書き戻せるか。印の場所を 1 つでも決められないときは false。 */
  hasTasks: boolean;
} {
  const { tokens, lines } = readBlocks(source);
  const slug = createSlugger();
  let hasDiagram = false;

  const renderer = new Renderer();
  const code = renderer.code;
  renderer.code = function (token) {
    if (token.lang?.trim().toLowerCase() !== "mermaid") {
      const tokens = codeTokens(token.text, token.lang);
      const html = code.call(this, token);
      const marked = tokens
        ? html.replace("<code", `<code data-tokens="${tokens}"`)
        : html;
      // 字下げのコードには、囲みの行がない
      return token.codeBlockStyle === "indented"
        ? marked
        : marked.replace("<pre", "<pre data-fenced");
    }
    hasDiagram = true;
    return `<pre class="diagram">${escapeHtml(token.text)}</pre>\n`;
  };
  // ブロックの中の行を、改行の数で数えられるようにする
  renderer.br = () => "<br>\n";
  const codespan = renderer.codespan;
  renderer.codespan = function (token) {
    if (!token.raw.includes("\n")) return codespan.call(this, token);
    const fence = /^`+/.exec(token.raw)?.[0].length ?? 0;
    const inner = token.raw.slice(fence, -fence);
    // 両端の空白は 1 つずつ除かれるので、改行だったら外に残す
    const trimmed = inner.length - token.text.length === 2;
    const text = trimmed ? inner.slice(1, -1) : inner;
    const edge = (character = "") =>
      trimmed && character === "\n" ? "\n" : "";
    return `${edge(inner[0])}<code>${escapeHtml(text)}</code>${edge(inner.at(-1))}`;
  };
  let tasks = 0;
  renderer.checkbox = ({ checked }) => {
    const index = tasks;
    tasks += 1;
    // 書き戻せるときだけ、枠の中のスクリプトが disabled を外す
    return `<input type="checkbox" data-task="${index}" disabled${checked ? " checked" : ""}> `;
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
  // 詰めて書いた項目の文には、印を付ける要素がない。先頭の文は項目の行でわかる
  const following = new Set<object>();
  const listitem = renderer.listitem;
  renderer.listitem = function (item) {
    for (const token of item.tokens)
      if (token.type === "text" && lines.get(token) !== lines.get(item))
        following.add(token);
    return listitem.call(this, item);
  };
  const text = renderer.text;
  renderer.text = function (token) {
    const content = text.call(this, token);
    const line = lines.get(token);
    return following.has(token)
      ? `<!--line:${line}-->${content}<!--/line:${line}-->`
      : content;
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
  const content = new Parser({ gfm: true, renderer }).parse(tokens);
  return {
    html: content,
    hasDiagram,
    hasTasks: tasks > 0 && tasks === findTasks(source)?.length,
  };
}

/** Markdown の記号を含む引用から、描いたあとの文を作る。 */
export function plainText(quote: string): string {
  return visibleText(
    new Parser({ gfm: true }).parse(new Lexer({ gfm: true }).lex(quote)),
  ).trim();
}
