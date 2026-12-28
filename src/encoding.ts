import { readFile } from "node:fs/promises";
import { documentKind } from "./documents.js";

/** HTML が自分で示した文字コード。BOM を先に見る。示していなければ null。 */
export function declaredEncoding(html: Buffer): string | null {
  // ブラウザーと同じく、先頭の 1024 バイトだけを見る
  const head = html.subarray(0, 1024).toString("latin1");
  if (head.startsWith("\xef\xbb\xbf")) return "utf-8";
  if (head.startsWith("\xff\xfe")) return "utf-16le";
  if (head.startsWith("\xfe\xff")) return "utf-16be";
  const label = /<meta[^>]*charset\s*=\s*["']?\s*([^\s"'/>;]+)/i.exec(
    head,
  )?.[1];
  if (label === undefined) return null;
  // meta を ASCII として読めた時点で UTF-16 ではないので、ブラウザーは UTF-8 とみなす
  return /^utf-16/i.test(label) ? "utf-8" : label;
}

/** 文書を、ペインに出すときと同じ文字コードで読む。Markdown はいつも UTF-8 で読む。 */
export async function readDocument(file: string): Promise<string> {
  const content = await readFile(file);
  const encoding =
    documentKind(file) === "html" ? declaredEncoding(content) : null;
  if (encoding !== null)
    try {
      return new TextDecoder(encoding).decode(content);
    } catch {
      // 知らない名前の文字コードは、UTF-8 で読む
    }
  return content.toString("utf8");
}
