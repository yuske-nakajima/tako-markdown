import { describe, expect, it } from "vitest";
import { plainText, renderMarkdown } from "../src/markdown.js";

/** 行の印の付いた要素の名前と行を、出てきた順に返す。 */
const linesOf = (source: string) =>
  [...renderMarkdown(source).html.matchAll(/<(\w+) data-line="(\d+)"/g)].map(
    ([, name, line]) => `${name}:${line}`,
  );

describe("renderMarkdown", () => {
  it("ブロックに、元の文の行を付ける", () => {
    expect(
      linesOf(
        [
          "",
          "# Title",
          "",
          "one",
          "two",
          "",
          "- a",
          "  more",
          "",
          "- b",
          "  - nested",
          "",
          "    ```js",
          "    code",
          "    ```",
          "- c",
          "",
          "> quoted",
          ">",
          "> again",
          "",
          "| a | b |",
          "| - | - |",
          "| 1 | 2 |",
          "",
          "---",
          "",
          "last",
        ].join("\n"),
      ),
    ).toEqual([
      "h1:2",
      "p:4",
      "ul:7",
      "li:7",
      "p:7",
      "li:10",
      "p:10",
      "ul:11",
      "li:11",
      "p:11",
      "pre:13",
      "li:16",
      "p:16",
      "blockquote:18",
      "p:18",
      "p:20",
      "table:22",
      "hr:26",
      "p:28",
    ]);
  });

  it("改行が CRLF でも行がずれない", () => {
    expect(linesOf("# A\r\n\r\nb\r\n")).toEqual(["h1:1", "p:3"]);
  });

  it("書かれた HTML は、前後のコメントで行を示す", () => {
    expect(renderMarkdown("a <b>b</b>\n\n<div>\nx\n</div>\n").html).toBe(
      '<p data-line="1">a <b>b</b></p>\n<!--line:3--><div>\nx\n</div>\n<!--/line:3-->',
    );
  });

  it("先頭の BOM があっても、最初の見出しを読む", () => {
    expect(renderMarkdown("\uFEFF# Title\n").html).toBe(
      '<h1 data-line="1" id="title">Title</h1>\n',
    );
  });

  it("見出しに、リンクで使える id を付ける", () => {
    const { html } = renderMarkdown("# My `Plan`, v2\n\n## 目的\n\n## 目的\n");
    expect([...html.matchAll(/id="([^"]*)"/g)].map(([, id]) => id)).toEqual([
      "my-plan-v2",
      "目的",
      "目的-1",
    ]);
  });

  it("mermaid のコードを、中身を文字のまま図の入れ物にする", () => {
    const { html, hasDiagram } = renderMarkdown(
      "```mermaid\nA --> B[<img src=x>]\n```\n",
    );
    expect(hasDiagram).toBe(true);
    expect(html).toContain('<pre data-line="1" class="diagram">');
    expect(html).not.toContain("<img");
    expect(renderMarkdown("```js\nx\n```").hasDiagram).toBe(false);
  });

  it("引用の Markdown の記号を外す", () => {
    expect(
      plainText("Use **bold** and [a link](https://a.example) & `x < y`"),
    ).toBe("Use bold and a link & x < y");
  });
});
