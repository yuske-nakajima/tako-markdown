// @vitest-environment jsdom
import {
  readTakoViewing,
  splitTakoReference,
  TAKO_REFERENCE_LIMIT,
  TAKO_VIEWING,
} from "@yuske-nakajima/tako-plugin-kit";
import { describe, expect, it } from "vitest";
import type { OpenedDocument } from "../../src/messages.js";
import { SELECTED_LIMITS, type Selected } from "../../src/quote.js";
import { markOf, selectionOf } from "../../src/web/pane/reference.js";

const plan: OpenedDocument = {
  id: "1",
  name: "plan.md",
  path: "/work/plan.md",
  kind: "markdown",
  version: "v1",
};
const selected: Selected = {
  text: "1 行目\n\n2 行目\n",
  lines: { start: 42, end: 50 },
  headings: ["設計", "会話の単位"],
};
/** tako が受け取る形。 */
const received = (selection: ReturnType<typeof selectionOf>) =>
  readTakoViewing({ type: TAKO_VIEWING, version: 1, cwd: null, selection })
    ?.selection;

describe("selectionOf", () => {
  it("文書の全体は、場所だけを添える", () => {
    expect(selectionOf(plan, null)).toEqual({
      label: "plan.md",
      attributes: { path: "/work/plan.md" },
      text: "",
    });
  });

  it("選んだ文章は、行と見出しと文を添える", () => {
    expect(selectionOf(plan, selected)).toEqual({
      label: "plan.md Lines 42–50",
      attributes: {
        path: "/work/plan.md",
        lines: "42-50",
        heading: "設計 > 会話の単位",
      },
      text: "1 行目\n\n2 行目",
    });
    const one = { ...selected, lines: { start: 3, end: 3 }, headings: [] };
    expect(selectionOf(plan, one).attributes).toEqual({
      path: "/work/plan.md",
      lines: "3",
    });
  });

  it("HTML の文書では、届いた行を使わず、文の始まりを名前にする", () => {
    const { label, attributes } = selectionOf(
      { ...plan, name: "a.html", path: "/work/a.html", kind: "html" },
      { ...selected, text: `  長い\n${"文".repeat(50)}` },
    );
    expect(attributes.lines).toBeUndefined();
    expect(label).toBe(`a.html “長い ${"文".repeat(27)}…”`);
  });

  it("長い名前、場所、見出し、文でも、tako が受け取れる", () => {
    const file = `/${"d".repeat(900)}/${"長".repeat(250)}.md`;
    const long = selectionOf(
      { ...plan, path: file, name: `${"長".repeat(250)}.md` },
      {
        ...selected,
        text: "a".repeat(SELECTED_LIMITS.text),
        headings: Array.from({ length: 6 }, () => "見".repeat(200)),
      },
    );
    const result = received(long);
    expect(result?.label).toHaveLength(TAKO_REFERENCE_LIMIT.label);
    expect(result?.attributes).toEqual({
      lines: "42-50",
      overflow: "path heading",
    });
    expect(result?.text.startsWith(`path: ${JSON.stringify(file)}\n`)).toBe(
      true,
    );
    expect(result?.text.endsWith("[truncated]")).toBe(true);
  });
});

it("コピーする文は、Claude が同じ場所を開ける印で囲む", () => {
  const mark = markOf(selectionOf(plan, selected));
  expect(splitTakoReference(mark).reference).toEqual({
    plugin: "markdown",
    attributes: {
      path: "/work/plan.md",
      lines: "42-50",
      heading: "設計 > 会話の単位",
    },
    text: "1 行目\n\n2 行目",
  });
});
