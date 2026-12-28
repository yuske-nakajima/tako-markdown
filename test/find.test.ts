// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "../src/markdown.js";
import {
  findText,
  matchForLines,
  setUpFind,
} from "../src/web/document/find.js";

function draw(source: string): void {
  document.body.innerHTML = `<article data-lines="${source.split("\n").length}">${renderMarkdown(source).html}</article>`;
}

const found = (query: string) =>
  findText(document, query).map((range) => range.toString());

describe("findText", () => {
  it("大文字と小文字を区別せず、強調やリンクをまたいで探す", () => {
    draw("Ship the **view**er and [the VIEWER](https://example.com).");
    expect(found("viewer")).toEqual(["viewer", "VIEWER"]);
  });

  it("続いた空白と改行を、1 つの空白とみなす", () => {
    draw("one\ntwo three");
    expect(found("  one   two ")).toEqual(["one\ntwo"]);
  });

  it("別の段落にまたがる一致を作らない", () => {
    draw("first\n\nsecond");
    expect(found("firstsecond")).toEqual([]);
    expect(found("first second")).toEqual([]);
  });

  it("記号をそのまま探し、空の文字では何も探さない", () => {
    draw("a.b (c) aXb");
    expect(found("a.b (c)")).toEqual(["a.b (c)"]);
    expect(found("  ")).toEqual([]);
  });

  it("見えない文字は探さない", () => {
    document.body.innerHTML =
      "<p hidden>apple</p><script>apple</script><p>apple</p>";
    expect(found("apple")).toHaveLength(1);
  });
});

describe("setUpFind", () => {
  it("検索欄を開き直しても、読んでいる位置の一致から続ける", () => {
    draw("apple\n\napple\n\napple\n\napple");
    const paragraphs = [...document.querySelectorAll("p")];
    // 3 つ目の段落が、画面の中ほどにある
    // jsdom の Range は、位置を測る関数を持たない
    Range.prototype.getBoundingClientRect = function (this: Range) {
      const index = paragraphs.indexOf(
        this.startContainer.parentElement as HTMLParagraphElement,
      );
      const top = window.innerHeight / 2 + (index - 2) * 300;
      return { top, bottom: top + 20 } as DOMRect;
    };
    const reveal = vi.fn();
    const finder = setUpFind(reveal);
    expect(finder.find("apple", "stay")).toEqual({ current: 3, total: 4 });
    expect(reveal).not.toHaveBeenCalled();
    expect(finder.find("apple", "next")).toEqual({ current: 4, total: 4 });
    expect(finder.find("apple", "stay")).toEqual({ current: 4, total: 4 });
    expect(finder.find("", "stay")).toEqual({ current: 0, total: 0 });
  });
});

describe("matchForLines", () => {
  const at = (query: string, lines: number[]) => {
    const matches = findText(document, query);
    const index = matchForLines(document, matches, lines);
    return { index, block: matches[index]?.startContainer.parentElement };
  };

  it("選んだ行の一致を選び、同じ行では順に数える", () => {
    draw("# apple\n\napple and apple\n\n| a |\n| --- |\n| apple |");
    expect(at("apple", [1]).block?.tagName).toBe("H1");
    expect(at("apple", [1, 3]).index).toBe(1);
    expect(at("apple", [1, 3, 3]).index).toBe(2);
    expect(at("apple", [1, 3, 3, 7]).block?.tagName).toBe("TD");
  });

  it("前の行に、描くと見えない一致があってもずれない", () => {
    draw("[x](https://example.com/apple)\n\napple");
    expect(at("apple", [1, 3]).index).toBe(0);
  });

  it("行の印のない HTML では、先頭から数える", () => {
    document.body.innerHTML = "<p>apple</p><p>apple</p>";
    expect(at("apple", [1, 1]).index).toBe(1);
    expect(at("apple", [1, 1, 1, 1]).index).toBe(1);
  });
});
