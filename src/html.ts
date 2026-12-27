import { decodeHTML } from "entities";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** 文字参照を、ブラウザーと同じ決まりで文字に戻す。 */
export function decodeEntities(text: string): string {
  return decodeHTML(text);
}

/** 描いた HTML から、読む人に見える文字だけを取り出す。 */
export function visibleText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ""));
}
