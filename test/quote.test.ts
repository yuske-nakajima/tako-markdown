import { describe, expect, it } from "vitest";
import { isFromDocument } from "../src/messages.js";
import { cutText, quotation, SELECTED_LIMITS } from "../src/quote.js";

const selected = {
  text: "1 行目\n\n2 行目\n",
  lines: { start: 12, end: 15 },
  headings: ["設計", "会話の単位"],
};

describe("quotation", () => {
  it("場所、見出し、引用の順に並べる", () => {
    expect(quotation("/work/plan.md", selected, "見出し")).toBe(
      "/work/plan.md:12-15\n見出し: 設計 > 会話の単位\n\n> 1 行目\n>\n> 2 行目\n",
    );
  });

  it("1 行だけなら範囲にせず、わからないものは省く", () => {
    expect(
      quotation(
        "/work/a.md",
        { text: "a", lines: { start: 3, end: 3 }, headings: [] },
        "見出し",
      ),
    ).toBe("/work/a.md:3\n\n> a\n");
    expect(
      quotation(
        "/work/a.html",
        { text: "a", lines: null, headings: [] },
        "見出し",
      ),
    ).toBe("/work/a.html\n\n> a\n");
  });
});

it("文書の枠から届いた引用の、形と長さを確かめる", () => {
  const check = (change: object) =>
    isFromDocument({
      type: "tako-markdown:quote",
      selected: { ...selected, ...change },
    });
  expect(check({})).toBe(true);
  expect(check({ lines: null })).toBe(true);
  expect(check({ lines: { start: "1", end: 2 } })).toBe(false);
  expect(check({ headings: [1] })).toBe(false);
  expect(check({ text: "a".repeat(SELECTED_LIMITS.text + 1) })).toBe(false);
});

it("長すぎる文章は、印を付けて切る", () => {
  expect(cutText("abc")).toBe("abc");
  const cut = cutText("a".repeat(SELECTED_LIMITS.text + 5));
  expect(cut).toHaveLength(SELECTED_LIMITS.text);
  expect(cut.endsWith("a…")).toBe(true);
});
