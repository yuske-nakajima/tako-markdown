// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/markdown.js";
import { locate } from "../src/web/document/locate.js";

const SOURCE = `# Plan

Ship the viewer first.

## Steps

- Write the code
- Ship the viewer first.

| name | state |
| --- | --- |
| viewer | done |
| review | next |

\`\`\`js
const a = 1;
\`\`\`

<div>
raw
</div>

<details><summary>More</summary><p>Folded text</p></details>

<p hidden>Secret text</p>
`;

beforeEach(() => {
  document.body.innerHTML = `<article data-lines="${SOURCE.split("\n").length}">${renderMarkdown(SOURCE).html}</article><script>Ship nothing</script>`;
});

const textAt = (place: Parameters<typeof locate>[1]) =>
  locate(document, place)?.toString().trim() ?? null;

describe("locate", () => {
  it("行から、その行を含む要素を選ぶ", () => {
    expect(textAt({ line: { start: 3, end: 3 } })).toBe(
      "Ship the viewer first.",
    );
    expect(textAt({ line: { start: 7, end: 7 } })).toBe("Write the code");
    expect(textAt({ line: { start: 16, end: 16 } })).toBe("const a = 1;");
    expect(textAt({ line: { start: 999, end: 999 } })).toBe(null);
  });

  it("表は、行ごとに選ぶ", () => {
    expect(textAt({ line: { start: 12, end: 12 } })).toMatch(/^viewer\s+done$/);
    expect(textAt({ line: { start: 13, end: 13 } })).toMatch(/^review\s+next$/);
  });

  it("書かれた HTML の行も選ぶ", () => {
    expect(textAt({ line: { start: 20, end: 20 } })).toBe("raw");
  });

  it("行の範囲は、最初から最後までを 1 つにまとめる", () => {
    expect(textAt({ line: { start: 3, end: 5 } })).toMatch(
      /^Ship the viewer first\.\s+Steps$/,
    );
  });

  it("見出しを、大文字と空白の違いを無視して選ぶ", () => {
    expect(textAt({ heading: ["steps"] })).toBe("Steps");
    expect(textAt({ heading: ["Missing"] })).toBe(null);
  });

  it("引用は、見出しと行より後ろを先に探す", () => {
    const quote = ["viewer first"];
    expect(
      locate(document, { quote })?.startContainer.parentElement?.tagName,
    ).toBe("P");
    expect(
      locate(document, { quote, heading: ["Steps"] })?.startContainer
        .parentElement?.tagName,
    ).toBe("LI");
  });

  it("読む人に見えない文字は、引用として見つけない", () => {
    expect(textAt({ quote: ["Ship nothing"] })).toBe(null);
    expect(textAt({ quote: ["Secret text"] })).toBe(null);
    // 折りたたみの中は、開けば見える
    expect(textAt({ quote: ["Folded text"] })).toBe("Folded text");
  });

  it("HTML では、ファイルから写したタグと文字参照を外して探す", () => {
    document.body.innerHTML =
      "<h2>Q&amp;A</h2><p><strong>Note:</strong> ship &amp; test&nbsp;it</p>";
    expect(
      textAt({ quote: ["<strong>Note:</strong> ship &amp; test&nbsp;it"] }),
    ).toBe("Note: ship & test\u00A0it");
    expect(textAt({ heading: ["Q&amp;A"] })).toBe("Q&A");
  });

  it("何も指定がなければ、先頭の要素を選ぶ", () => {
    expect(textAt({})).toBe("Plan");
  });

  it("リンクの id を選ぶ", () => {
    expect(textAt({ fragment: "steps" })).toBe("Steps");
    expect(textAt({ fragment: "none" })).toBe(null);
  });
});
