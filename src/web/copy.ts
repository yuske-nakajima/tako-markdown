/** 別のオリジンの枠の中では Clipboard API を使えないので、選択した文字を写す。 */
export function copyText(text: string): boolean {
  const focused = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.style.cssText = "position: fixed; top: 0; opacity: 0;";
  // モーダルの外の要素は、選択できない
  (document.querySelector("dialog:modal") ?? document.body).append(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}
