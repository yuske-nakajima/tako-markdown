import hljs from "highlight.js";
import { visibleText } from "./html.js";

/** これより長いコードは、表示が遅れないよう色を分けない。 */
const MAX_LENGTH = 20_000;
/** 文法によっては、Base64 や空行のような長い並びに、長さの 2 乗の時間がかかる。 */
const LONG_RUN = /[\w+/=.]{200}|\s{200}/;

/** highlight.js の種別と色の名前。null は、色の付いた範囲の中で本文の色に戻す種別。 */
const SCOPES: Record<string, string | null> = {
  keyword: "keyword",
  doctag: "keyword",
  "template-tag": "keyword",
  "template-variable": "keyword",
  type: "keyword",
  title: "entity",
  attr: "constant",
  attribute: "constant",
  literal: "constant",
  meta: "constant",
  number: "constant",
  operator: "constant",
  variable: "constant",
  "selector-attr": "constant",
  "selector-class": "constant",
  "selector-id": "constant",
  section: "constant",
  regexp: "string",
  string: "string",
  built_in: "variable",
  symbol: "variable",
  bullet: "variable",
  comment: "comment",
  code: "comment",
  formula: "comment",
  name: "tag",
  quote: "tag",
  "selector-tag": "tag",
  "selector-pseudo": "tag",
  addition: "inserted",
  deletion: "deleted",
  subst: null,
};

/**
 * コードの中の、色を付ける範囲を返す。
 * 要素で囲むと、引用やコメントの文章がテキストノードをまたぐので、範囲だけを渡す。
 * @param info コードの囲みに書かれた文字。最初の語を言語の名前として読む
 * @returns `<色>:<始まり>:<終わり>` を空白で区切ったもの。色を分けないときは空文字
 */
export function codeTokens(code: string, info: string | undefined): string {
  const language = info?.trim().split(/[\s{:,]/, 1)[0];
  if (
    !language ||
    code.length > MAX_LENGTH ||
    LONG_RUN.test(code) ||
    !hljs.getLanguage(language)
  )
    return "";
  const { value } = hljs.highlight(code, { language, ignoreIllegals: true });
  const tokens: string[] = [];
  const stack: Array<string | null> = [null];
  let offset = 0;
  for (const [part] of value.matchAll(/<span class="[^"]*">|<\/span>|[^<]+/g)) {
    if (part === "</span>") {
      stack.pop();
    } else if (part.startsWith("<")) {
      const scope = /hljs-([\w-]+)/.exec(part)?.[1] ?? "";
      const color = SCOPES[scope];
      stack.push(color === undefined ? (stack.at(-1) ?? null) : color);
    } else {
      // highlight.js は &#x27; を使うが、visibleText が読むのは &#39;
      const end =
        offset + visibleText(part.replaceAll("&#x27;", "&#39;")).length;
      const color = stack.at(-1);
      if (color) tokens.push(`${color}:${offset}:${end}`);
      offset = end;
    }
  }
  return tokens.join(" ");
}
