const JAPANESE = {
  empty:
    "開いている文書はありません。Claude に、Markdown か HTML のファイルを見せるよう頼んでください。",
  documents: "開いた文書",
  dismiss: "閉じる",
  link: "リンク先はブラウザーで開いてください:",
  notFound: "ファイルが見つかりません。",
  unsupported: "表示できるのは Markdown と HTML のファイルです。",
  tooLarge: "ファイルが大きすぎて表示できません。",
  unreadable: "ファイルを読む権限がありません。",
  failed: "文書を開けませんでした。",
  disconnected: "プラグインのサーバーにつながりません。つなぎ直しています。",
  expand: "図を大きくする",
  close: "図を閉じる",
  enlargeImage: "画像を大きくする",
  closeImage: "画像を閉じる",
  copy: "コピー",
  copied: "コピーしました",
  copyFailed: "コピーできません",
  toc: "目次",
  closeToc: "目次を閉じる",
  wide: "幅いっぱいに広げる",
  taskChanged:
    "表示したあとにファイルが変わったので、チェックを保存しませんでした。",
};

const ENGLISH: typeof JAPANESE = {
  empty: "No document is open. Ask Claude to show a Markdown or HTML file.",
  documents: "Opened documents",
  dismiss: "Dismiss",
  link: "Open this link in your browser:",
  notFound: "The file was not found.",
  unsupported: "Only Markdown and HTML files can be shown.",
  tooLarge: "The file is too large to show.",
  unreadable: "You do not have permission to read the file.",
  failed: "The document could not be opened.",
  disconnected: "Lost the connection to the plugin's server. Reconnecting.",
  expand: "Enlarge the diagram",
  close: "Close the diagram",
  enlargeImage: "Enlarge the image",
  closeImage: "Close the image",
  copy: "Copy",
  copied: "Copied",
  copyFailed: "Could not copy",
  toc: "Contents",
  closeToc: "Close the contents",
  wide: "Use the full width",
  taskChanged:
    "The file changed after it was shown, so the check was not saved.",
};

/** ブラウザーの言語に合わせた文言。 */
export const messages = /^ja\b/i.test(navigator.language) ? JAPANESE : ENGLISH;
