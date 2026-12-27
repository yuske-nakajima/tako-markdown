import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CommentStore } from "../src/comment-store.js";
import { createMcpServer } from "../src/mcp.js";
import { OpenedFiles } from "../src/opened-files.js";

let root: string;
let client: Client;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tako-markdown-")));
  const [near, far] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "1.0.0" });
  await createMcpServer(root).connect(far);
  await client.connect(near);
});

afterEach(async () => {
  await client.close();
  rmSync(root, { recursive: true, force: true });
});

async function call(name: string, args: object) {
  const result = await client.callTool({
    name,
    arguments: args as Record<string, unknown>,
  });
  const [content] = result.content as Array<{ text: string }>;
  const text = content?.text ?? "";
  return result.isError ? { error: text } : JSON.parse(text);
}

it("利用者のコメントを読み、画像を付けて返事し、直した文章に付け直す", async () => {
  const file = path.join(root, "plan.md");
  const image = path.join(root, "図 1.png");
  await writeFile(file, "# 計画\n\n先に **表示** を出す。\n");
  await writeFile(image, Buffer.from("89504e470d0a1a0a00", "hex"));
  const store = new CommentStore(root);
  const { id } = await store.create(
    file,
    { quote: "先に表示を出す。" },
    { kind: "user" },
    "なぜ先？",
  );
  expect(await call("list_comment_threads", { path: file })).toMatchObject({
    threads: [{ threadId: id, quote: "先に表示を出す。", needsReply: true }],
    unlinked: [],
  });

  await writeFile(file, "# 計画\n\n検索はあとで足します。\n");
  const replied = await call("reply_comment_thread", {
    threadId: id,
    body: `直しました\n\n![図](<${image}>)`,
  });
  expect(replied).toEqual({
    threadId: id,
    unlinked: [{ threadId: id, quote: "先に表示を出す。" }],
  });
  const { comments } = await call("get_comment_thread", { threadId: id });
  expect(comments[1]).toMatchObject({
    author: "agent",
    body: "直しました\n\n![図](attachment:1)",
    attachments: [{ name: "図 1.png" }],
  });

  expect(
    await call("relink_comment_threads", {
      links: [
        { threadId: id, quote: "検索はあとで足します。" },
        { threadId: "none", detach: true },
      ],
    }),
  ).toMatchObject({ results: [{ ok: true }, { ok: false }] });
  expect(await call("list_comment_threads", {})).toMatchObject({
    threads: [{ needsReply: false, unreadByUser: true }],
    unlinked: [],
  });
});

it("1 か所に決まらない引用と、文書でないファイルを断る", async () => {
  const file = path.join(root, "a.md");
  await writeFile(file, "同じ文\n\n同じ文\n");
  const create = (args: object) =>
    call("create_comment_thread", { path: file, body: "x", ...args });
  expect((await create({ quote: "同じ文" })).error).toContain("more than once");
  expect((await create({ quote: "ない文" })).error).toContain("not appear");
  expect((await create({ path: `${root}/a.png` })).error).toContain("Markdown");
  expect((await create({ attachments: [file] })).error).toContain("PNG");
  const { threadId } = await create({});
  await call("resolve_comment_thread", { threadId });
  expect((await call("list_comment_threads", {})).threads).toEqual([]);
});

it("ファイルを足して、並べ、外す。まとめて変える操作は、途中で断ると何も変えない", async () => {
  const files = ["a.md", "b.md"].map((name) => path.join(root, name));
  for (const file of files) await writeFile(file, "# 題名\n");
  const added = await call("add_files", { paths: files });
  expect(added).toMatchObject({
    files: [
      { status: "added", reason: "selected", workspace: { selected: true } },
      { status: "added" },
    ],
    suggestion: { directories: [root] },
  });
  const [a, b] = added.files.map(({ id }: { id: string }) => id);
  const { error } = await call("update_files", {
    files: [
      { fileId: b, position: 1 },
      { fileId: a, favoritePosition: 1 },
    ],
  });
  expect(error).toContain("favorite");
  const list = async () =>
    (await call("list_workspace_files", {})).files.map(
      ({ id, favoritePosition }: Record<string, unknown>) => [
        id,
        favoritePosition,
      ],
    );
  expect(await list()).toEqual([
    [a, null],
    [b, null],
  ]);
  await call("update_files", {
    files: [
      { fileId: b, position: 1, favorite: true },
      { fileId: a, favorite: true, favoritePosition: 1 },
    ],
  });
  expect(await list()).toEqual([
    [b, 2],
    [a, 1],
  ]);
  expect(await call("remove_files", { fileIds: [a, "none"] })).toEqual({
    files: [
      { id: a, status: "removed", path: files[0] },
      { id: "none", status: "missing" },
    ],
  });
});

it("ワークスペースを作って紐づけ、開いた文書を返す", async () => {
  const { id } = await call("create_workspace", { name: "資料" });
  await call("update_workspace", {
    workspaceId: id,
    description: "設計の資料",
    addDirectories: [root],
  });
  await call("set_routing_guide", { guide: "下書きは入れない" });
  expect(await call("list_workspaces", {})).toMatchObject({
    guide: "下書きは入れない",
    workspaces: [
      { selected: true },
      { id, selected: false, description: "設計の資料", directories: [root] },
    ],
  });
  expect(await call("list_open_documents", {})).toEqual({
    current: null,
    recent: [],
  });
  const opened = new OpenedFiles(root);
  for (const file of ["/a.md", "/b.md", "/a.md"]) await opened.add(file);
  expect(await call("list_open_documents", {})).toEqual({
    current: "/a.md",
    recent: ["/b.md"],
  });
});
