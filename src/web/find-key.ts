/** ブラウザーの「ページ内を検索」と同じキーか。ブラウザーの検索は、文書の枠の中だけを探せない。 */
export const isFindKey = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) &&
  !event.altKey &&
  !event.shiftKey &&
  event.key.toLowerCase() === "f";
