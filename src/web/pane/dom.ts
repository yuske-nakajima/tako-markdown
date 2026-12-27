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

export function button(
  label: string,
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
