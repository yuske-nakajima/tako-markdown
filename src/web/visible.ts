/** 要素に大きさがあるか。隠した枠の中でも、innerWidth は隠す前の値のまま変わらない。 */
export const hasSize = (element: Element) =>
  element.getBoundingClientRect().width > 0;

/** 要素が隠れたときと、出たときに呼ぶ。 */
export function watchVisible(
  element: Element,
  onChange: (visible: boolean) => void,
): () => void {
  let visible = hasSize(element);
  const observer = new ResizeObserver(() => {
    if (hasSize(element) === visible) return;
    visible = !visible;
    onChange(visible);
  });
  observer.observe(element);
  return () => observer.disconnect();
}

/** 要素が出るまで待つ。 */
export async function untilVisible(element: Element): Promise<void> {
  if (hasSize(element)) return;
  await new Promise<void>((resolve) => {
    const stop = watchVisible(element, () => {
      stop();
      resolve();
    });
  });
}
