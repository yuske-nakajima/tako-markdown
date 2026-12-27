type Child = Node | string | null | false;

/** 要素を作る。文字は、HTML として解釈しない。 */
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: { className?: string; title?: string; hidden?: boolean } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  Object.assign(created, options);
  created.append(
    ...children.filter((child): child is Node | string => Boolean(child)),
  );
  return created;
}

const ICONS = {
  files: "M2.5 3.5h11v9h-11zM6 3.5v9",
  find: "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3l3.2 3.2",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  star: "M8 2l1.8 3.8 4.2.6-3 2.9.7 4.2L8 11.5l-3.7 2 .7-4.2-3-2.9 4.2-.6z",
  up: "M4 10l4-4 4 4",
  down: "M4 6l4 4 4-4",
} as const;

export function icon(name: keyof typeof ICONS): SVGSVGElement {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.dataset.icon = name;
  const path = document.createElementNS(namespace, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

export function button(
  label: string | Node,
  onClick: () => void,
  options: { className?: string; name?: string } = {},
): HTMLButtonElement {
  const created = element(
    "button",
    options.className ? { className: options.className } : {},
    label,
  );
  created.type = "button";
  if (options.name) {
    created.title = options.name;
    created.setAttribute("aria-label", options.name);
  }
  created.addEventListener("click", onClick);
  return created;
}
