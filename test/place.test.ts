import { describe, expect, it } from "vitest";
import { parseTarget } from "../src/place.js";

describe("parseTarget", () => {
  it("絶対パスだけでも、JSON でも受ける", () => {
    expect(parseTarget("/docs/plan.md")).toEqual({ path: "/docs/plan.md" });
    expect(
      parseTarget(
        '{"path":"/docs/plan.md","line":3,"endLine":5,"heading":"Goal","quote":"ship it"}',
      ),
    ).toEqual({
      path: "/docs/plan.md",
      line: { start: 3, end: 5 },
      heading: "Goal",
      quote: "ship it",
    });
    expect(parseTarget('{"path":"/a.md","line":3}').line).toEqual({
      start: 3,
      end: 3,
    });
  });

  it.each([
    "",
    "{",
    "{}",
    '{"path":"/a.md","line":0}',
    '{"path":"/a.md","line":"3"}',
    '{"path":"/a.md","line":5,"endLine":3}',
    '{"path":"/a.md","endLine":3}',
    '{"path":"/a.md","quote":" "}',
    '{"path":"/a.md","text":"typo"}',
  ])("形が違うものを断る: %s", (target) => {
    expect(() => parseTarget(target)).toThrow();
  });
});
