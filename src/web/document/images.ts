/** これより小さい画像は、バッジや絵文字なので大きくしない。 */
const MIN_SIZE = 64;
/** これより短い動きは、ドラッグではなく押したとみなす。 */
const DRAG_DISTANCE = 4;
const PAN_STEP = 60;

interface Point {
  x: number;
  y: number;
}

export interface Images {
  /** 大きくした画像を閉じる。 */
  close(): void;
}

/** 画像を画面いっぱいに出し、拡大と移動ができるようにする。 */
export function setUpImages(labels: {
  enlargeImage: string;
  closeImage: string;
}): Images {
  let close = () => {};

  const open = (source: HTMLImageElement) => {
    close();
    const overlay = document.createElement("div");
    overlay.className = "image-overlay";
    overlay.dataset.takoUi = "";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", source.alt || labels.enlargeImage);
    const image = document.createElement("img");
    image.src = source.currentSrc || source.src;
    image.alt = source.alt;
    image.draggable = false;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "×";
    button.title = labels.closeImage;
    button.setAttribute("aria-label", labels.closeImage);
    overlay.append(image, button);
    document.body.append(overlay);

    // scale は画面に収めた大きさを 1 とする倍率。x と y は、画像と画面の中心の差
    const view = { scale: 1, x: 0, y: 0 };
    let fit = 1;
    const limit = (offset: number, size: number, area: number) => {
      const room = Math.max(0, (size - area) / 2);
      return Math.min(room, Math.max(-room, offset));
    };
    const draw = () => {
      const { clientWidth, clientHeight } = overlay;
      fit = Math.min(
        clientWidth / source.naturalWidth,
        clientHeight / source.naturalHeight,
      );
      const width = source.naturalWidth * fit * view.scale;
      const height = source.naturalHeight * fit * view.scale;
      view.x = limit(view.x, width, clientWidth);
      view.y = limit(view.y, height, clientHeight);
      Object.assign(image.style, {
        width: `${width}px`,
        height: `${height}px`,
        left: `${(clientWidth - width) / 2 + view.x}px`,
        top: `${(clientHeight - height) / 2 + view.y}px`,
      });
    };
    const pan = (x: number, y: number) => {
      view.x += x;
      view.y += y;
      draw();
    };
    const zoom = (
      factor: number,
      at: Point = {
        x: overlay.clientWidth / 2,
        y: overlay.clientHeight / 2,
      },
    ) => {
      const next = Math.min(
        Math.max(8, 2 / fit),
        Math.max(1, view.scale * factor),
      );
      const ratio = next / view.scale;
      const x = at.x - overlay.clientWidth / 2;
      const y = at.y - overlay.clientHeight / 2;
      view.x = x - (x - view.x) * ratio;
      view.y = y - (y - view.y) * ratio;
      view.scale = next;
      draw();
    };

    overlay.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        const unit =
          event.deltaMode === 1
            ? 16
            : event.deltaMode === 2
              ? overlay.clientHeight
              : 1;
        // トラックパッドのピンチは、ctrlKey の付いた小さい値で届く
        zoom(Math.exp(-event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.002)), {
          x: event.clientX,
          y: event.clientY,
        });
      },
      { passive: false },
    );

    const pointers = new Map<number, Point>();
    let start: Point = { x: 0, y: 0 };
    let moved = false;
    overlay.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.target === button) return;
      const point = { x: event.clientX, y: event.clientY };
      if (pointers.size === 0) {
        start = point;
        moved = false;
      }
      pointers.set(event.pointerId, point);
      overlay.setPointerCapture(event.pointerId);
    });
    overlay.addEventListener("pointermove", (event) => {
      const last = pointers.get(event.pointerId);
      if (!last) return;
      const next = { x: event.clientX, y: event.clientY };
      const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
      if (!other) {
        if (
          !moved &&
          Math.hypot(next.x - start.x, next.y - start.y) <= DRAG_DISTANCE
        )
          return;
        moved = true;
        pointers.set(event.pointerId, next);
        pan(next.x - last.x, next.y - last.y);
        return;
      }
      moved = true;
      pointers.set(event.pointerId, next);
      pan((next.x - last.x) / 2, (next.y - last.y) / 2);
      const before = Math.hypot(last.x - other.x, last.y - other.y);
      if (before > 0)
        zoom(Math.hypot(next.x - other.x, next.y - other.y) / before, {
          x: (next.x + other.x) / 2,
          y: (next.y + other.y) / 2,
        });
    });
    const release = (event: PointerEvent) => pointers.delete(event.pointerId);
    overlay.addEventListener("pointerup", release);
    overlay.addEventListener("pointercancel", release);
    overlay.addEventListener("click", (event) => {
      if (event.target === button || !moved) close();
    });

    const keys: Record<string, () => void> = {
      Escape: () => close(),
      "+": () => zoom(1.25),
      "=": () => zoom(1.25),
      "-": () => zoom(0.8),
      "0": () => zoom(0),
      ArrowLeft: () => pan(PAN_STEP, 0),
      ArrowRight: () => pan(-PAN_STEP, 0),
      ArrowUp: () => pan(0, PAN_STEP),
      ArrowDown: () => pan(0, -PAN_STEP),
      // 操作できるのは閉じるボタンだけなので、裏の本文へフォーカスを移さない
      Tab: () => button.focus(),
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey)
        return;
      const action = keys[event.key];
      if (!action) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      action();
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", draw);
    close = () => {
      close = () => {};
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", draw);
      overlay.remove();
      if (document.hasFocus()) source.focus({ preventScroll: true });
    };
    draw();
    button.focus({ preventScroll: true });
  };

  const prepare = (image: HTMLImageElement) => {
    if (
      !image.naturalWidth ||
      (image.width < MIN_SIZE && image.height < MIN_SIZE)
    )
      return;
    image.dataset.zoom = "";
    image.tabIndex = 0;
    image.setAttribute("role", "button");
    image.setAttribute(
      "aria-label",
      image.alt ? `${labels.enlargeImage}: ${image.alt}` : labels.enlargeImage,
    );
    image.addEventListener("click", () => open(image));
    image.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open(image);
    });
  };
  for (const image of document.querySelectorAll<HTMLImageElement>(
    "article[data-lines] img",
  )) {
    // 押したときの動きを自分で持つ要素の中では、大きくしない
    if (image.closest("a, button, summary, label")) continue;
    if (image.complete) prepare(image);
    else image.addEventListener("load", () => prepare(image), { once: true });
  }
  return { close: () => close() };
}
