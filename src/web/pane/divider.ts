const MIN_WIDTH = 160;
/** 文書に残す幅。 */
const REST = 320;
const KEY_STEP = 20;

/** 一覧と文書の境目を動かして、一覧の幅を変える。 */
export function setUpDivider(
  divider: HTMLElement,
  panel: HTMLElement,
  onChange: (width: number) => void,
): (width: number) => void {
  let width = 0;
  const apply = (wanted: number) => {
    const room = (panel.parentElement?.clientWidth ?? 0) - REST;
    width = Math.round(Math.max(MIN_WIDTH, Math.min(wanted, room)));
    panel.style.setProperty("--width", `${width}px`);
    divider.setAttribute("aria-valuenow", String(width));
  };
  divider.setAttribute("aria-valuemin", String(MIN_WIDTH));
  divider.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    // 文書の枠の上に出ても、動きを受け取り続ける
    divider.setPointerCapture(event.pointerId);
    const from = event.clientX - panel.getBoundingClientRect().width;
    const move = ({ clientX }: PointerEvent) => apply(clientX - from);
    divider.addEventListener("pointermove", move);
    divider.addEventListener(
      "lostpointercapture",
      () => {
        divider.removeEventListener("pointermove", move);
        onChange(width);
      },
      { once: true },
    );
  });
  divider.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -KEY_STEP, ArrowRight: KEY_STEP }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    apply(panel.getBoundingClientRect().width + step);
    onChange(width);
  });
  return (saved) => {
    // 狭い間は CSS で収め、広がったら元の幅に戻す
    width = saved;
    panel.style.setProperty("--width", `${saved}px`);
    divider.setAttribute("aria-valuenow", String(saved));
  };
}
