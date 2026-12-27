import type { SearchFile, SearchLine, SearchView } from "../../workspaces.js";
import { messages } from "../language.js";
import { button, element } from "./dom.js";

function marked({ text, ranges }: SearchLine): Array<Node | string> {
  const parts: Array<Node | string> = [];
  let at = 0;
  for (const { start, end } of ranges) {
    parts.push(
      text.slice(at, start),
      element("mark", {}, text.slice(start, end)),
    );
    at = end;
  }
  return [...parts, text.slice(at)];
}

/** 選んだ行の最初の一致までの、すべての一致の行。 */
function linesUntil(file: SearchFile, chosen: SearchLine): number[] {
  const lines: number[] = [];
  for (const [index, line] of file.lines.entries()) {
    if (line === chosen) break;
    const next = file.lines[index + 1]?.first ?? file.matches;
    for (let count = line.first; count < next; count += 1)
      lines.push(line.line);
  }
  return [...lines, chosen.line];
}

function fileButton(file: SearchFile, onClick: () => void): HTMLElement {
  const row = button("", onClick, { className: "open" });
  row.title = file.path;
  row.append(
    element("strong", {}, file.title),
    element("small", {}, file.name),
  );
  return row;
}

/** 全文の検索の結果を並べる。 */
export function drawResults(
  view: SearchView,
  /** lines は、選んだものまでの一致の行。ファイルの名前を押したときはない。 */
  onOpen: (file: SearchFile, lines: number[] | null) => void,
): Node[] {
  const total =
    view.files.length === 0
      ? messages.noMatches
      : messages.matches(view.matches, view.files.length);
  return [
    element("p", { className: "hint" }, total),
    view.truncated
      ? element("p", { className: "hint" }, messages.truncated)
      : null,
    view.unreadable.length > 0
      ? element(
          "p",
          { className: "hint", title: view.unreadable.join("\n") },
          messages.unreadableFiles(view.unreadable.length),
        )
      : null,
    ...view.files.map((file) =>
      element(
        "section",
        {},
        fileButton(file, () => onOpen(file, null)),
        ...file.lines.map((line) => {
          const row = button("", () => onOpen(file, linesUntil(file, line)), {
            className: "line",
          });
          row.append(
            element("span", { className: "number" }, String(line.line)),
            element("span", {}, ...marked(line)),
          );
          return row;
        }),
      ),
    ),
  ].filter((node) => node !== null);
}
