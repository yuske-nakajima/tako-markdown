import { describe, expect, it } from "vitest";
import {
  buildFolders,
  type Folder,
  filesIn,
} from "../src/web/pane/folder-tree.js";

const entry = (path: string) => ({
  path,
  name: path.split(/[\\/]/).at(-1) ?? path,
});

type Drawn = { [folder: string]: Drawn } | string[];
const draw = (folder: Folder<{ name: string }>): Drawn => ({
  ...Object.fromEntries(
    folder.folders.map((child) => [child.name, draw(child)]),
  ),
  ...(folder.files.length > 0 && {
    "": folder.files.map(({ name }) => name),
  }),
});

describe("buildFolders", () => {
  it("すべてを含むフォルダーを上にし、1 つだけのフォルダーをまとめる", () => {
    const root = buildFolders(
      [
        "/work/docs/plan.md",
        "/work/docs/a/b/note.md",
        "/work/docs/item10.md",
        "/work/docs/item2.md",
      ].map(entry),
    );
    expect(root?.path).toBe("/work/docs");
    expect(root?.name).toBe("docs");
    expect(root && draw(root)).toEqual({
      "a/b": { "": ["note.md"] },
      "": ["item2.md", "item10.md", "plan.md"],
    });
    expect(root && filesIn(root).map(({ name }) => name)).toEqual([
      "note.md",
      "item2.md",
      "item10.md",
      "plan.md",
    ]);
  });

  it("共通のフォルダーがなければ、いちばん上のフォルダーから分ける", () => {
    const root = buildFolders(["/a/one.md", "/b/two.md"].map(entry));
    expect(root?.path).toBe("/");
    expect(root?.folders.map(({ name }) => name)).toEqual(["a", "b"]);
  });

  it("Windows の場所も分ける", () => {
    const root = buildFolders(
      ["C:\\docs\\one.md", "C:\\docs\\sub\\two.md"].map(entry),
    );
    expect(root?.path).toBe("C:\\docs");
    expect(root?.folders[0]?.path).toBe("C:\\docs\\sub");
  });

  it("ファイルがなければ null", () => {
    expect(buildFolders([])).toBe(null);
  });
});
