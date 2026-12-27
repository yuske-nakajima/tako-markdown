import { button, element, icon } from "./dom.js";

export interface MenuItem {
  label: string;
  onSelect(): void;
  disabled?: boolean;
}

function show(anchor: HTMLElement, items: MenuItem[]): void {
  const menu = element("div", { className: "menu" });
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  const choices = items.map(({ label, onSelect, disabled }) => {
    const choice = button(label, () => {
      menu.hidePopover();
      onSelect();
    });
    choice.setAttribute("role", "menuitem");
    choice.disabled = disabled ?? false;
    return choice;
  });
  menu.append(...choices);
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const enabled = choices.filter((choice) => !choice.disabled);
    const at = enabled.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    enabled.at((at + step) % enabled.length)?.focus();
  });
  menu.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState !== "closed") return;
    const hadFocus = menu.contains(document.activeElement);
    menu.remove();
    anchor.setAttribute("aria-expanded", "false");
    if (hadFocus || document.activeElement === document.body) anchor.focus();
  });
  document.body.append(menu);
  menu.showPopover();
  anchor.setAttribute("aria-expanded", "true");
  const from = anchor.getBoundingClientRect();
  const { width, height } = menu.getBoundingClientRect();
  const below = from.bottom + 4;
  menu.style.left = `${Math.max(4, Math.min(from.right - width, window.innerWidth - width - 4))}px`;
  menu.style.top = `${Math.max(4, below + height < window.innerHeight ? below : from.top - height - 4)}px`;
  choices.find((choice) => !choice.disabled)?.focus();
}

/** 押すと操作の一覧を出すボタン。中身は、出すときに決める。 */
export function menuButton(
  name: string,
  items: () => MenuItem[],
): HTMLButtonElement {
  const opener = button(icon("more"), () => show(opener, items()), { name });
  opener.setAttribute("aria-haspopup", "menu");
  opener.setAttribute("aria-expanded", "false");
  return opener;
}
