import { describe, expect, it } from "vitest";
import { compactText, locatePassage } from "../src/passage.js";

const find = (text: string, quote: string, from = 0) => {
  const compact = compactText(text);
  const found = locatePassage(compact, [quote], from);
  return found && compact.slice(found.start, found.end);
};

describe("locatePassage", () => {
  it("改行と空白の違いを無視して探す", () => {
    expect(find("The quick\n  brown fox", "quick brown")).toBe("quickbrown");
  });

  it("同じ文章が複数あれば、指した場所より後ろを先に選ぶ", () => {
    expect(locatePassage("abcXabcX", ["abc"], 2)).toEqual({ start: 4, end: 7 });
    expect(locatePassage("abcXabcX", ["abc"], 6)).toEqual({ start: 0, end: 3 });
  });

  it("少し違う引用でも、よく似た 1 か所を選ぶ", () => {
    expect(
      find(
        "First we build the viewer for documents. Then we add review.",
        "First we built the viewer for the documents.",
      ),
    ).toBe("Firstwebuildtheviewerfordocuments.");
  });

  it("似た箇所がないか、決められないときは選ばない", () => {
    expect(
      find("Nothing here is alike at all.", "完全に別の文章を探している場合"),
    ).toBe(null);
    expect(
      find(
        "Install the package on server A. Install the package on server B.",
        "Install the package on server C.",
      ),
    ).toBe(null);
  });
});
