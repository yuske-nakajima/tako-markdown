import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/markdown.js";
import { setTask } from "../src/tasks.js";

describe("setTask", () => {
  it.each([
    ["長い囲みの中の短い囲み", "````\n```\n- [ ] sample\n````\n- [ ] real\n"],
    ["囲みの中の言語名の付いた行", "```\n```js\n- [ ] x\n```\n- [ ] real\n"],
    [
      "項目の中の字下げした囲み",
      "1. a\n\n    ```\n    - [ ] x\n    ```\n\n- [ ] real\n",
    ],
    ["引用の中", "> - [ ] real\n"],
    ["重なった一覧", "- a\n  - - [ ] real\n"],
    ["CRLF と BOM", "\uFEFF- [ ] real\r\n\r\ntext\r\n"],
    ["書かれた HTML の後ろ", "<pre>\n- [ ] x\n</pre>\n\n- [ ] real\n"],
  ])("描いた項目の印だけを変える: %s", (_name, source) => {
    expect(renderMarkdown(source).hasTasks).toBe(true);
    expect(setTask(source, 0, true)).toBe(
      source.replace("[ ] real", "[x] real"),
    );
  });

  it("続く項目を、描いた順に数える", () => {
    const source = "- [ ] a\n  - [x] b\n\n  text\n- [ ] c\n";
    expect(setTask(source, 1, false)).toBe(source.replace("[x]", "[ ]"));
    expect(setTask(source, 2, true)).toBe(source.replace("[ ] c", "[x] c"));
  });

  it("印のように見える文は、項目として数えない", () => {
    const source = "- [ ] - [ ] a\n- [ ] b\n";
    expect(renderMarkdown(source).hasTasks).toBe(true);
    expect(setTask(source, 1, true)).toBe(source.replace("[ ] b", "[x] b"));
    expect(setTask(source, 2, true)).toBeNull();
  });
});
