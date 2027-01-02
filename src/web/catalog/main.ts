import { type ThemeName, themeCss } from "@yuske-nakajima/tako-plugin-kit";
import "../document/style.css";
import "../pane/style.css";
import "../pane/files.css";
import "../pane/dialog.css";
import "./catalog.css";
import { button, element } from "../pane/dom.js";
import { answer } from "./data.js";
import { createSamples } from "./samples.js";

// 部品は、プラグインのサーバーの代わりに見本のデータを読む
window.fetch = async (input) =>
  Response.json(answer(new URL(String(input), window.location.href).pathname));

const { card, samples } = createSamples();
const setTheme = (theme: ThemeName) => {
  document.documentElement.dataset.takoTheme = theme;
  card.setTheme(theme);
};
document.head.append(element("style", {}, themeCss()));
setTheme("light");
document.body.append(
  element(
    "header",
    {},
    button("Light", () => setTheme("light")),
    button("Dark", () => setTheme("dark")),
  ),
  ...samples.map(({ name, content }) =>
    element(
      "section",
      { className: "sample" },
      element("h2", {}, name),
      content,
    ),
  ),
);
