import { expect, it } from "vitest";
import { codeTokens } from "../src/code-tokens.js";

it("色の範囲を、描いた文字の位置で返す", () => {
  const code = "const a = '<b>&';";
  const tokens = codeTokens(code, "ts")
    .split(" ")
    .map((token) => {
      const [color, start, end] = token.split(":");
      return [color, code.slice(Number(start), Number(end))];
    });
  expect(tokens).toContainEqual(["keyword", "const"]);
  expect(tokens).toContainEqual(["string", "'<b>&'"]);
});

it("言語がわからないコードと、長い並びのあるコードは色を分けない", () => {
  expect(codeTokens("const a = 1;", undefined)).toBe("");
  expect(codeTokens("const a = 1;", "未知")).toBe("");
  expect(codeTokens(`const a = "${"A".repeat(300)}";`, "ts")).toBe("");
});
