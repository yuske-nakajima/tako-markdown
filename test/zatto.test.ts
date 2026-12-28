import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommentStore } from "../src/comment-store.js";
import { isUnread } from "../src/comments.js";
import { WorkspaceStore } from "../src/workspace-store.js";
import { orderedFavorites } from "../src/workspaces.js";
import { hasZatto, importZatto } from "../src/zatto.js";

const PNG = Buffer.from("89504e470d0a1a0a00", "hex");

let root: string;
let zatto: string;
let lists: WorkspaceStore;
let comments: CommentStore;
const at = (name: string) => path.join(root, name);
const save = (name: string, value: unknown) =>
  writeFile(path.join(zatto, name), JSON.stringify(value));

const entry = (id: string, name: string, rest = {}) => ({
  id,
  absPath: at(name),
  title: name,
  addedAt: 1,
  ...rest,
});

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tako-markdown-")));
  zatto = at("zatto");
  await mkdir(path.join(zatto, "review-attachments"), { recursive: true });
  for (const name of ["a.md", "b.md", "c.html"])
    await writeFile(at(name), "# 計画\n\n先に表示を出す。\n");
  await writeFile(path.join(zatto, "review-attachments/img.png"), PNG);
  await save("workspaces.json", {
    version: 2,
    activeWorkspaceId: "w2",
    workspaces: [
      {
        id: "default",
        name: "Default",
        entries: [
          entry("e1", "a.md", { favorite: true, favoriteRank: 1 }),
          entry("e2", "b.md", { favorite: true, favoriteRank: 0 }),
        ],
      },
      {
        id: "w2",
        name: "資料",
        description: "設計の資料",
        directories: [root],
        entries: [entry("e3", "c.html"), entry("e4", "notes.txt")],
      },
    ],
    routing: { guide: "下書きは入れない" },
  });
  await save("threads.json", {
    version: 1,
    threads: [
      {
        id: "-dash",
        entryId: "e1",
        anchor: { exact: "先に表示を出す。", prefix: "計画", suffix: "" },
        resolved: false,
        createdAt: 10,
        comments: [
          {
            id: "c1",
            author: { kind: "user" },
            body: "なぜ？",
            createdAt: 10,
          },
          {
            id: "c2",
            author: { kind: "llm", session: "s", client: "claude" },
            body: "![消えた](attachment:1) ![図](attachment:2)",
            createdAt: 20,
            attachments: ["gone", "img"].map((id) => ({
              id,
              name: `${id}.png`,
              type: "image/png",
              path: `/elsewhere/review-attachments/${id}.png`,
            })),
          },
        ],
      },
      {
        id: "orphan",
        entryId: "none",
        anchor: null,
        resolved: true,
        createdAt: 1,
        comments: [
          { id: "c3", author: { kind: "user" }, body: "x", createdAt: 1 },
        ],
      },
    ],
  });
  lists = new WorkspaceStore(at("data"));
  comments = new CommentStore(at("data"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** ファイルごとの中身と更新の時刻。 */
async function snapshot(): Promise<Record<string, string>> {
  const files = await readdir(zatto, { recursive: true });
  return Object.fromEntries(
    await Promise.all(
      files.sort().map(async (name) => {
        const file = path.join(zatto, name);
        const info = await stat(file);
        const digest = info.isFile()
          ? createHash("sha256")
              .update(await readFile(file))
              .digest("hex")
          : "";
        return [name, `${info.mtimeMs} ${digest}`] as const;
      }),
    ),
  );
}

describe("importZatto", () => {
  it("一覧、お気に入り、振り分け、コメントを写し、元のデータを変えない", async () => {
    const before = await snapshot();
    expect(await importZatto(lists, comments, zatto)).toEqual({
      files: 3,
      threads: 1,
      lostThreads: 0,
      lostImages: 1,
      skipped: [at("notes.txt")],
    });
    expect(await snapshot()).toEqual(before);

    const data = await lists.read();
    expect(data.active).toBe("w2");
    expect(data.guide).toBe("下書きは入れない");
    const [first, second] = data.workspaces;
    expect(first?.entries.map(({ path: file }) => file)).toEqual([
      at("a.md"),
      at("b.md"),
    ]);
    expect(
      orderedFavorites(first?.entries ?? []).map(({ path: file }) => file),
    ).toEqual([at("b.md"), at("a.md")]);
    expect(second).toMatchObject({
      name: "資料",
      description: "設計の資料",
      directories: [root],
    });

    const [thread] = await comments.list(at("a.md"));
    expect(thread?.id).toMatch(/^[0-9a-f]{16}$/);
    expect(thread && isUnread(thread)).toBe(false);
    const reply = thread?.comments[1];
    expect(reply?.author).toEqual({
      kind: "agent",
      session: "s",
      client: "claude",
    });
    expect(reply?.body).toBe("![消えた](attachment:0) ![図](attachment:1)");
    const image = reply?.attachments?.[0];
    expect(image?.path.startsWith(at("data"))).toBe(true);
    expect(await readFile(image?.path ?? "")).toEqual(PNG);
  });

  it("読めないスレッドと画像だけを飛ばす", async () => {
    const file = path.join(zatto, "threads.json");
    const { threads } = JSON.parse(await readFile(file, "utf8"));
    const [good] = threads;
    good.comments[1].attachments[0] = {
      id: "img",
      name: "img.png",
      type: "image/svg+xml",
      path: "/elsewhere/img.png",
    };
    const user = { kind: "user" };
    await save("threads.json", {
      version: 1,
      threads: [
        null,
        { id: "x", entryId: "e1", comments: [{ author: null }] },
        { ...good, id: "y", createdAt: "昨日" },
        { ...good, id: "z", comments: [] },
        { ...good, id: "v", anchor: { exact: "先に" } },
        { ...good, id: "w", comments: [{ id: "c", author: user, body: 1 }] },
        good,
      ],
    });
    expect(await importZatto(lists, comments, zatto)).toMatchObject({
      files: 3,
      threads: 1,
      lostThreads: 6,
      lostImages: 1,
    });
  });

  it("もう一度行っても増えず、使い始めたあとの変更を残す", async () => {
    await importZatto(lists, comments, zatto);
    await lists.describe("w2", { name: "改めた", description: "別の説明" });
    await lists.select("default");
    await lists.setGuide("別の方針");
    expect(await importZatto(lists, comments, zatto)).toMatchObject({
      files: 0,
      threads: 0,
    });
    const data = await lists.read();
    expect(data).toMatchObject({ active: "default", guide: "別の方針" });
    expect(data.workspaces[1]).toMatchObject({
      name: "改めた",
      description: "別の説明",
    });
    expect(await readdir(at("data/comment-images"))).toHaveLength(1);
  });

  it("すでにある一覧の後ろに足す", async () => {
    await lists.add([at("b.md"), at("c.html")]);
    const [, own] = (await lists.read()).workspaces[0]?.entries ?? [];
    await lists.change([{ id: own?.id ?? "", favorite: true }]);
    await importZatto(lists, comments, zatto);
    const data = await lists.read();
    expect(data.active).toBe("default");
    const entries = data.workspaces[0]?.entries ?? [];
    expect(entries.map(({ path: file }) => path.basename(file))).toEqual([
      "b.md",
      "c.html",
      "a.md",
    ]);
    expect(
      orderedFavorites(entries).map(({ path: file }) => path.basename(file)),
    ).toEqual(["c.html", "a.md"]);
  });

  it("ワークスペースのない版のデータも読む", async () => {
    const old = at("old");
    await mkdir(old);
    await writeFile(
      path.join(old, "session.json"),
      JSON.stringify({ entries: [entry("e1", "a.md")] }),
    );
    expect(await hasZatto(old)).toBe(true);
    expect(await importZatto(lists, comments, old)).toMatchObject({ files: 1 });
  });

  it("読めないデータでは、何も写さない", async () => {
    expect(await hasZatto(at("none"))).toBe(false);
    await expect(
      importZatto(lists, comments, at("none")),
    ).rejects.toMatchObject({ code: "no-zatto" });
    await save("threads.json", { version: 9 });
    await expect(importZatto(lists, comments, zatto)).rejects.toMatchObject({
      code: "not-zatto",
    });
    expect((await lists.read()).workspaces[0]?.entries).toEqual([]);
  });
});
