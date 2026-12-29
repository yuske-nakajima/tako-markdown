// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/markdown.js";
import {
  anchorOfRange,
  locate,
  locateAnchors,
  placeOfRange,
} from "../src/web/document/locate.js";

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

describe("コメントする文章", () => {
  const select = (from: string, to: string) => {
    const start = locate(document, { quote: [from] }) as Range;
    const end = locate(document, { quote: [to] }) as Range;
    const range = document.createRange();
    range.setStart(start.startContainer, start.startOffset);
    range.setEnd(end.endContainer, end.endOffset);
    return range;
  };

  it("選んだ範囲を覚え、同じ範囲を探し直す", () => {
    const anchor = anchorOfRange(document, select("Write", "code"));
    expect(anchor).toMatchObject({ exact: "Write the code" });
    expect(anchor?.prefix.endsWith("Steps")).toBe(true);
    const [found] = locateAnchors(document, [anchor as never]);
    expect(found?.toString()).toBe("Write the code");
  });

  it("同じ文が 2 か所にあっても、選んだほうを探し直す", () => {
    const range = locate(document, {
      quote: ["Ship the viewer first."],
      heading: ["Steps"],
    }) as Range;
    const anchor = anchorOfRange(document, range);
    const [found] = locateAnchors(document, [anchor as never]);
    expect(found?.startContainer.parentElement?.tagName).toBe("LI");
  });

  it("要素をまたいで選べ、文書にない文章は null になる", () => {
    const anchor = anchorOfRange(document, select("viewer first", "Steps"));
    const [found, missing] = locateAnchors(document, [
      anchor as never,
      { exact: "Nowhere in this document", prefix: "", suffix: "" },
    ]);
    expect(found?.toString().replace(/\s+/g, " ")).toBe("viewer first. Steps");
    expect(missing).toBe(null);
  });

  it("文字のない範囲は、コメントできない", () => {
    const range = document.createRange();
    range.setStart(document.body, 0);
    range.collapse(true);
    expect(anchorOfRange(document, range)).toBe(null);
  });
});

describe("選んだ範囲の場所", () => {
  const placeAt = (place: Parameters<typeof locate>[1]) =>
    placeOfRange(document, locate(document, place) as Range);

  it("行と、上の階層から並べた見出しを返す", () => {
    expect(placeAt({ quote: ["viewer first"] })).toEqual({
      lines: { start: 3, end: 3 },
      headings: ["Plan"],
    });
    expect(placeAt({ quote: ["Write the code"] })).toEqual({
      lines: { start: 7, end: 7 },
      headings: ["Plan", "Steps"],
    });
    expect(placeAt({ quote: ["review next"] })?.lines).toEqual({
      start: 13,
      end: 13,
    });
    expect(placeAt({ quote: ["raw"] })?.lines?.start).toBe(20);
  });

  it("ブロックをまたぐ範囲は、最初と最後の行にする", () => {
    expect(placeAt({ line: { start: 3, end: 7 } })?.lines).toEqual({
      start: 3,
      end: 7,
    });
  });

  it("同じ階層の見出しは、近いものだけにする", () => {
    document.body.innerHTML =
      "<h1>A</h1><h2>B</h2><h3>C</h3><h2>D</h2><p>text</p><h2>E</h2>";
    expect(placeAt({ quote: ["text"] })).toEqual({
      lines: null,
      headings: ["A", "D"],
    });
  });

  it("段落とコードの中では、選んだ行を返す", () => {
    const { html } = renderMarkdown(
      "a1\na2  \na3\n\n```js\nc1\nc2\nc3\n```\n\n    d1\n    d2\n\n- e1\n  e2\n",
    );
    document.body.innerHTML = `<article data-lines="15">${html}</article>`;
    const linesOf = (quote: string) => placeAt({ quote: [quote] })?.lines;
    expect(linesOf("a2")).toEqual({ start: 2, end: 2 });
    expect(linesOf("a3")).toEqual({ start: 3, end: 3 });
    expect(linesOf("c2 c3")).toEqual({ start: 7, end: 8 });
    expect(linesOf("d2")).toEqual({ start: 12, end: 12 });
    expect(linesOf("e2")).toEqual({ start: 15, end: 15 });
    document.body.innerHTML = `<article data-lines="6">${
      renderMarkdown("f1 `npm\ninstall` f2\nf3 <!-- x\ny --> f4\nf5 `` ` ``")
        .html
    }</article>`;
    expect(linesOf("npm install")).toEqual({ start: 1, end: 2 });
    expect(linesOf("f3")).toEqual({ start: 3, end: 3 });
    expect(linesOf("f5")).toEqual({ start: 5, end: 5 });
    document.body.innerHTML = `<article data-lines="7">${
      renderMarkdown("- g1\n  ```\n  x\n  ```\n  g2\n  g3\n- g4\n").html
    }</article>`;
    expect(linesOf("x")).toEqual({ start: 3, end: 3 });
    expect(linesOf("g2")).toEqual({ start: 5, end: 5 });
    expect(linesOf("g3")).toEqual({ start: 6, end: 6 });
    expect(linesOf("g4")).toEqual({ start: 7, end: 7 });
  });
});
