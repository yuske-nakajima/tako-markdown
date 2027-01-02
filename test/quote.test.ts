import { expect, it } from "vitest";
import { isFromDocument } from "../src/messages.js";
import { cutText, SELECTED_LIMITS } from "../src/quote.js";

const selected = {
  text: "1 行目\n\n2 行目\n",
  lines: { start: 12, end: 15 },
  headings: ["設計", "会話の単位"],
};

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

it("文書の枠から届いた選択は、外した知らせか、正しい形だけを受ける", () => {
  const check = (value: unknown) =>
    isFromDocument({
      type: "tako-markdown:selection",
      selected: value,
      key: "",
    });
  expect(check(null)).toBe(true);
  expect(check(selected)).toBe(true);
  expect(check(undefined)).toBe(false);
  expect(check({ ...selected, headings: "a" })).toBe(false);
});

it("長すぎる文章は、印を付けて切る", () => {
  expect(cutText("abc")).toBe("abc");
  const cut = cutText("a".repeat(SELECTED_LIMITS.text + 5));
  expect(cut).toHaveLength(SELECTED_LIMITS.text);
  expect(cut.endsWith("a…")).toBe(true);
});
