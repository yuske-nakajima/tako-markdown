/** 見出しがこの高さまで上がったら、その節を読んでいるとみなす。 */
const READING_LINE = 80;
/** 目次を本文の横に並べる幅。style.css の @media と合わせる。 */
const BESIDE_WIDTH = 720;

export interface TableOfContents {
  /** 目次を出せるだけの見出しがあるか。 */
  available: boolean;
  setOpen(open: boolean): void;
}

/**
 * Markdown の見出しの目次を作る。
 * @param onMove 見出しへ移ったとき
 * @param onClose 閉じるボタンか、本文を覆う幅で見出しを選んだとき
 */
export function setUpToc(options: {
  labels: { toc: string; closeToc: string };
  onMove: () => void;
  onClose: () => void;
}): TableOfContents {
  const headings = [
    ...document.querySelectorAll<HTMLElement>(
      "article[data-lines] :is(h1, h2, h3, h4, h5, h6)",
    ),
  ].filter((heading) => heading.textContent?.trim());
  if (headings.length < 2) return { available: false, setOpen: () => {} };

  const levels = headings.map((heading) => Number(heading.tagName.slice(1)));
  const top = Math.min(...levels);
  const nav = document.createElement("nav");
  nav.className = "toc";
  nav.dataset.takoUi = "";
  nav.setAttribute("aria-label", options.labels.toc);
  nav.hidden = true;
  const title = document.createElement("p");
  title.textContent = options.labels.toc;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "×";
  close.title = options.labels.closeToc;
  close.setAttribute("aria-label", options.labels.closeToc);
  close.addEventListener("click", options.onClose);
  const list = document.createElement("ul");
  nav.append(title, close, list);

  /** 選んだ見出しと、そのときの位置。末尾に近い見出しは上まで動かせないので、そこにいる間は選んだものを指す。 */
  let picked: { index: number; top: number } | null = null;
  const links = headings.map((heading, index) => {
    const item = document.createElement("li");
    const link = document.createElement("button");
    link.type = "button";
    link.className = "toc-link";
    link.textContent = heading.textContent?.trim() ?? "";
    link.style.paddingInlineStart = `${8 + ((levels[index] ?? top) - top) * 12}px`;
    link.addEventListener("click", () => {
      for (
        let details = heading.closest("details");
        details;
        details = details.parentElement?.closest("details") ?? null
      )
        details.open = true;
      heading.scrollIntoView({ block: "start", behavior: "instant" });
      picked = { index, top: window.scrollY };
      update();
      options.onMove();
      // 並べて出せる幅では、開いたままにする
      if (window.innerWidth < BESIDE_WIDTH) options.onClose();
    });
    item.append(link);
    list.append(item);
    return link;
  });

  const readingIndex = (): number => {
    if (picked && Math.abs(picked.top - window.scrollY) < 1)
      return picked.index;
    picked = null;
    const end =
      document.documentElement.scrollHeight -
      document.documentElement.clientHeight;
    // 末尾まで来ると、残りの見出しは上まで上がらない
    const line =
      end > 0 && window.scrollY >= end - 1 ? window.innerHeight : READING_LINE;
    let reading = -1;
    for (const [index, heading] of headings.entries()) {
      // 閉じた折りたたみの中の見出しは、位置を持たない
      if (heading.getClientRects().length === 0) continue;
      if (heading.getBoundingClientRect().top > line) break;
      reading = index;
    }
    return reading;
  };
  function update(): void {
    if (nav.hidden) return;
    const reading = readingIndex();
    for (const [index, link] of links.entries())
      if (index === reading) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
  }
  document.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  document.body.append(nav);
  return {
    available: true,
    setOpen(open) {
      nav.hidden = !open;
      document.documentElement.toggleAttribute("data-toc", open);
      update();
    },
  };
}
