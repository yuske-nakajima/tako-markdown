import { realpath } from "node:fs/promises";
import path from "node:path";
import { type Anchor, anchorAt } from "./anchor.js";
import { documentKind } from "./documents.js";
import { readDocument } from "./encoding.js";
import { decodeEntities, visibleText } from "./html.js";
import { plainText, renderMarkdown } from "./markdown.js";
import type { OpenedDocument } from "./messages.js";
import { compactText } from "./passage.js";

/** 同じファイルを、シンボリックリンクを通した別の名前で指しても、同じ文書として扱うための場所。 */
export async function documentKey(file: string): Promise<string> {
  const resolved = path.resolve(file);
  return realpath(resolved).catch(() => resolved);
}

/** 読む人に見える文字を、空白を除いて返す。 */
export async function readDocumentText(file: string): Promise<string> {
  const source = await readDocument(file);
  const html =
    documentKind(file) === "markdown" ? renderMarkdown(source).html : source;
  return compactText(
    decodeEntities(
      html
        .replace(
          /<(script|style|title|noscript|template)\b[\s\S]*?<\/\1\s*>/gi,
          " ",
        )
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<[^>]*>/g, " "),
    ),
  );
}

/** 引用が指す文章。1 か所に決まらないときは、理由の誤りにする。 */
export function anchorForQuote(
  text: string,
  quote: string,
  kind: OpenedDocument["kind"],
): Anchor {
  // ファイルから写した引用は、Markdown の記号や、タグと文字参照を含む
  const written =
    [quote, kind === "markdown" ? plainText(quote) : visibleText(quote)].find(
      (item) => text.includes(compactText(item)),
    ) ?? "";
  const needle = compactText(written);
  const start = needle ? text.indexOf(needle) : -1;
  if (start < 0)
    throw new Error(
      "The quoted text does not appear in the file. Quote text copied from the current document.",
    );
  if (text.indexOf(needle, start + 1) >= 0)
    throw new Error(
      "The quoted text appears more than once in the file. Quote a longer passage.",
    );
  return anchorAt(text, { start, end: start + needle.length }, written.trim());
}

/** 一覧に出す題名。HTML は title、Markdown は最初の見出しで、なければファイルの名前にする。 */
export async function readTitle(file: string): Promise<string> {
  const name = path.basename(file);
  const source = await readDocument(file).catch(() => "");
  const html =
    documentKind(file) === "markdown"
      ? /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(renderMarkdown(source).html)
      : /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  const title = visibleText(html?.[1] ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return title.slice(0, 200) || name;
}
