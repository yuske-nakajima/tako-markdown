// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer } from "../../src/web/catalog/data.js";
import { createSamples } from "../../src/web/catalog/samples.js";

const WEB = path.join(import.meta.dirname, "../../src/web");

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
    },
  );
  vi.stubGlobal("fetch", async (input: string) =>
    Response.json(answer(input.split("?")[0] ?? "")),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("部品の見本", () => {
  it("どの部品も描き、データも出す", async () => {
    const { samples } = createSamples();
    for (const { content } of samples)
      expect(content.childElementCount).toBeGreaterThan(0);
    const textOf = (name: string) =>
      samples.find((sample) => sample.name === name)?.content.textContent;
    await vi.waitFor(() => {
      expect(textOf("Files")).toContain("Meeting notes");
      expect(textOf("Comments")).toContain("Why the viewer first?");
      expect(textOf("Comments")).toContain("Open the conversation");
    });
  });
});

describe("見た目の決まり", () => {
  it("角を丸めるのは、ボタンだけにする", () => {
    const files = [
      ...["pane", "document", "catalog"].flatMap((directory) =>
        readdirSync(path.join(WEB, directory))
          .filter((name) => name.endsWith(".css"))
          .map((name) => `${directory}/${name}`),
      ),
      "document/selection-card.ts",
    ];
    const rounded = files
      .flatMap(
        (name) =>
          readFileSync(path.join(WEB, name), "utf8").match(
            /[^{}]+\{[^{}]*border-radius[^{}]*\}/g,
          ) ?? [],
      )
      .filter((rule) => !/border-radius: 0;/.test(rule));
    expect(rounded.length).toBeGreaterThan(0);
    for (const rule of rounded) {
      expect(rule).toContain("border-radius: var(--tako-radius-button);");
      expect(rule.split("{")[0]?.trim()).toMatch(/(?:button|\.code-copy)$/);
    }
  });
});
