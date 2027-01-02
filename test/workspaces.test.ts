import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { locateAnchor } from "../src/anchor.js";
import { BACKUP_LIMIT } from "../src/backups.js";
import { anchorForQuote, readDocumentText } from "../src/document-text.js";
import { searchEntries } from "../src/search.js";
import { WorkspaceActions } from "../src/workspace-actions.js";
import { WorkspaceStore } from "../src/workspace-store.js";
import { SEARCH_LIMITS, WORKSPACE_LIMITS } from "../src/workspaces.js";

let root: string;
let data: string;
let store: WorkspaceStore;
let actions: WorkspaceActions;

const at = (name: string) => path.join(root, name);

async function write(name: string, text = `# ${name}\n`): Promise<string> {
  await mkdir(path.dirname(at(name)), { recursive: true });
  await writeFile(at(name), text);
  return at(name);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tako-markdown-")));
  data = at("data");
  store = new WorkspaceStore(data);
  actions = new WorkspaceActions(store);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const names = async (view: "entries" | "favorites" = "entries") => {
  const { entries, favorites } = await actions.view();
  return view === "entries"
    ? entries.map(({ name }) => name)
    : favorites.map((id) => entries.find((entry) => entry.id === id)?.name);
};

describe("一覧", () => {
  it("題名を付けて足し、すでにあるものと、開けないものを知らせる", async () => {
    const plan = await write("plan.md", "前書き\n\n# 計画 **案**\n");
    const page = await write("page.html", "<title>A &amp; B</title><h1>x</h1>");
    const none = await write("none.md", "見出しなし\n");
    await store.add([plan]);
    const { files } = await store.add([
      plan,
      page,
      none,
      at("gone.md"),
      at("a.png"),
    ]);
    expect(files.map(({ status }) => status)).toEqual([
      "existing",
      "added",
      "added",
      "missing",
      "unsupported",
    ]);
    expect((await actions.view()).entries.map(({ title }) => title)).toEqual([
      "計画 案",
      "A & B",
      "none.md",
    ]);
  });

  it("並べ替えの間にほかから足されたものは、後ろに残す", async () => {
    await store.add([await write("a.md"), await write("b.md")]);
    const { entries } = await actions.view();
    await store.add([await write("c.md")]);
    await actions.run("reorder", {
      view: "list",
      ids: entries.map(({ id }) => id).reverse(),
    });
    expect(await names()).toEqual(["b.md", "a.md", "c.md"]);
  });

  it("お気に入りは、一覧とは別の順を持つ", async () => {
    for (const name of ["a.md", "b.md", "c.md"])
      await store.add([await write(name)]);
    const { entries } = await actions.view();
    const [a, b, c] = entries.map(({ id }) => id) as [string, string, string];
    for (const id of [c, a, b])
      await actions.run("favorite", { id, favorite: true });
    expect(await names("favorites")).toEqual(["c.md", "a.md", "b.md"]);
    await actions.run("reorder", { view: "favorites", ids: [b, c, a] });
    await actions.run("favorite", { id: c, favorite: false });
    await actions.run("favorite", { id: c, favorite: true });
    expect(await names("favorites")).toEqual(["b.md", "a.md", "c.md"]);
    expect(await names()).toEqual(["a.md", "b.md", "c.md"]);
  });

  it("消えたファイルも一覧に残し、見つからないことを示す", async () => {
    await store.add([await write("a.md")]);
    await unlink(at("a.md"));
    expect((await actions.view()).entries).toMatchObject([{ missing: true }]);
  });

  it("書き換える前の中身を、20 世代まで残す", async () => {
    for (let index = 0; index < BACKUP_LIMIT + 5; index += 1)
      await store.create(`${index}`);
    const kept = (await readdir(path.join(data, "backups"))).sort();
    expect(kept).toHaveLength(BACKUP_LIMIT);
    const last = await readFile(
      path.join(data, "backups", kept.at(-1) as string),
      "utf8",
    );
    expect(JSON.parse(last).workspaces.at(-1).name).toBe(`${BACKUP_LIMIT + 3}`);
  });

  it.skipIf(process.getuid?.() === 0)(
    "控えの置き場を一覧できなくても、控えを残す",
    async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const directory = path.join(data, "backups");
      await store.create("a");
      await store.create("b");
      const before = (await readdir(directory)).length;
      await chmod(directory, 0o300);
      try {
        await store.create("c");
      } finally {
        await chmod(directory, 0o700);
        vi.restoreAllMocks();
      }
      expect(await readdir(directory)).toHaveLength(before + 1);
    },
  );

  it.each([
    ["同じ時刻に続けて書いても", 0],
    ["書くたびに時計が戻っても", -60_000],
  ])("%s、控えを書いた順に並べ、古いものから消す", async (_, step) => {
    const start = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    try {
      for (let index = 0; index < BACKUP_LIMIT + 5; index += 1) {
        vi.setSystemTime(start + index * step);
        // 画面のサーバーと MCP は、別々のプロセスから書く
        await new WorkspaceStore(data).create(`${index}`);
      }
    } finally {
      vi.useRealTimers();
    }
    const directory = path.join(data, "backups");
    const kept = (await readdir(directory)).sort();
    const names = await Promise.all(
      kept.map(
        async (file) =>
          JSON.parse(
            await readFile(path.join(directory, file), "utf8"),
          ).workspaces.at(-1).name,
      ),
    );
    expect(names).toEqual(
      Array.from({ length: BACKUP_LIMIT }, (_, index) => `${index + 4}`),
    );
  });

  it("壊れた一覧を、空の一覧で上書きしない", async () => {
    await mkdir(data);
    await writeFile(path.join(data, "workspaces.json"), "{");
    await expect(store.create("x")).rejects.toThrow("workspaces.json");
    expect(await readFile(path.join(data, "workspaces.json"), "utf8")).toBe(
      "{",
    );
  });
});

describe("ワークスペース", () => {
  it("作ると選ばれ、消すと残ったものに移り、最後の 1 つは消せない", async () => {
    await actions.run("create", { name: " 資料 " });
    const view = await actions.view();
    expect(view.workspaces.map(({ name }) => name)).toEqual([
      "Default",
      "資料",
    ]);
    expect(view.active).toBe(view.workspaces[1]?.id);
    await actions.run("delete", { workspace: view.active });
    expect((await actions.view()).active).toBe("default");
    await expect(
      actions.run("delete", { workspace: "default" }),
    ).rejects.toMatchObject({ code: "last-workspace" });
  });

  it("紐づけたうち最も深いもの、作業ディレクトリー、選んでいるものの順に振り分ける", async () => {
    const outer = await store.create("外");
    const inner = await store.create("内");
    await mkdir(at("repo/docs"), { recursive: true });
    await symlink(at("repo"), at("link"));
    await store.describe(outer.id, { addDirectories: [at("link")] });
    await store.describe(inner.id, { addDirectories: [at("repo/docs")] });
    const files = [
      await write("repo/a.md"),
      await write("repo/docs/b.md"),
      await write("else/c.md"),
    ];
    const reasons = async (workingDirectory?: string) =>
      (
        await store.add(files, workingDirectory ? { workingDirectory } : {})
      ).files.map(({ workspace, reason }) => [workspace, reason]);
    expect(await reasons(at("repo"))).toEqual([
      [outer.id, "directory"],
      [inner.id, "directory"],
      [outer.id, "workingDirectory"],
    ]);
    expect((await reasons())[2]).toEqual(["default", "selected"]);
  });

  it("紐づけの提案は、同じディレクトリーに 1 日 1 回だけにする", async () => {
    const file = await write("notes/a.md");
    expect((await store.add([file])).suggested).toEqual([at("notes")]);
    expect((await store.add([file])).suggested).toEqual([]);
  });

  it("1 つのディレクトリーは、最後に紐づけた 1 か所だけに残す", async () => {
    const { id } = await store.create("資料");
    await mkdir(at("docs"));
    await store.describe("default", { directories: [at("docs")] });
    await store.describe(id, { directories: [at("docs")] });
    const { workspaces } = await actions.view();
    expect(workspaces.map(({ directories }) => directories)).toEqual([
      [],
      [at("docs")],
    ]);
  });
});

it("紐づけるディレクトリーは ~/ でも書け、絶対パスでなければ理由を付けて断る", async () => {
  const describe = (directory: string) =>
    actions.run("describe", {
      workspace: "default",
      directories: [directory],
    });
  await describe("~/tako-markdown-test");
  expect((await store.read()).workspaces[0]?.directories?.[0]).toMatch(
    /^[^~].*tako-markdown-test$/,
  );
  await expect(describe("docs")).rejects.toMatchObject({
    code: "not-absolute",
  });
});

describe("フォルダーと読み込み", () => {
  it("フォルダーは、範囲を聞いてから足す", async () => {
    await write("docs/b.md");
    await write("docs/a.HTML");
    await write("docs/sub/c.markdown");
    await write("docs/node_modules/x/README.md");
    await write("docs/.git/d.md");
    await symlink(at("docs/b.md"), at("docs/link.md"));
    expect(await actions.run("add", { path: at("docs") })).toEqual({
      folder: at("docs"),
    });
    await actions.run("add", { path: at("docs"), recursive: false });
    expect(await names()).toEqual(["a.HTML", "b.md"]);
    expect(
      await actions.run("add", { path: at("docs"), recursive: true }),
    ).toEqual({ added: 1, existing: 2, skipped: [] });
  });

  it("足せないものを、理由を分けて断る", async () => {
    await mkdir(at("empty"));
    await write("a.png");
    for (const [body, code] of [
      [{ path: "a.md" }, "not-absolute"],
      [{ path: at("gone.md") }, "not-found"],
      [{ path: at("a.png") }, "unsupported"],
      [{ path: at("empty"), recursive: true }, "no-files"],
    ] as const)
      await expect(actions.run("add", body)).rejects.toMatchObject({ code });
  });

  it("書き出した一覧を、足すか置き換えて読み込む", async () => {
    await store.add([await write("b.md"), await write("a.md")]);
    const { list } = await actions.export(null, true);
    expect(list.entries.map((entry) => path.basename(entry.path))).toEqual([
      "a.md",
      "b.md",
    ]);
    const { workspaces } = await actions.view();
    const workspace = workspaces[0]?.id;
    const [first] = (await actions.view()).entries;
    await actions.run("favorite", { id: first?.id, favorite: true });
    await store.add([await write("c.md")]);
    await actions.run("import", { workspace, list });
    expect(await names()).toEqual(["b.md", "a.md", "c.md"]);
    await actions.run("import", { workspace, list, replace: true });
    expect(await names()).toEqual(["a.md", "b.md"]);
    expect(await names("favorites")).toEqual(["b.md"]);
    // 外付けのディスクを外したときのように、いまは見つからないファイルも残す
    await rename(at("b.md"), at("away.md"));
    expect(
      await actions.run("import", { workspace, list, replace: true }),
    ).toMatchObject({ existing: 2, skipped: [] });
    expect(await names("favorites")).toEqual(["b.md"]);
    await rename(at("away.md"), at("b.md"));
    await expect(
      actions.run("import", {
        workspace,
        replace: true,
        list: { ...list, entries: [{ path: at("gone.md") }] },
      }),
    ).rejects.toMatchObject({ code: "no-files" });
    expect(await names()).toEqual(["a.md", "b.md"]);
    await expect(
      actions.run("import", { workspace, list: [] }),
    ).rejects.toMatchObject({ code: "not-list" });
  });
});

it("1 度に足せる数を超える一覧も、書き出したものなら読み込む", async () => {
  const files = Array.from({ length: WORKSPACE_LIMITS.added }, (_, index) => ({
    path: at(`gone-${index}.md`),
  }));
  const list = {
    format: "tako-markdown-list",
    version: 1,
    entries: [...files, { path: await write("a.md") }],
  };
  for (const replace of [false, true])
    await actions.run("import", { workspace: "default", list, replace });
  expect(await names()).toEqual(["a.md"]);
  await expect(
    store.add(list.entries.map((entry) => entry.path)),
  ).rejects.toMatchObject({ code: "too-many" });
});

describe("検索", () => {
  const search = async (query: string) =>
    searchEntries((await store.read()).workspaces[0]?.entries ?? [], query);

  it("記号をそのまま、大文字と小文字を区別せずに探す", async () => {
    await store.add([await write("a.md", "x\nfoo(Bar) と FOO(bar)\nfoo\n")]);
    const { matches, files } = await search("foo(bar)");
    expect(matches).toBe(2);
    expect(files[0]?.lines).toEqual([
      {
        line: 2,
        first: 0,
        text: "foo(Bar) と FOO(bar)",
        ranges: [
          { start: 0, end: 8 },
          { start: 11, end: 19 },
        ],
      },
    ]);
  });

  it("HTML は、見える文字だけを探し、行の番号を保つ", async () => {
    await store.add([
      await write(
        "a.html",
        "<style>\n.word {}\n</style>\n<p\n class='word'>a &lt;word&gt;</p>",
      ),
    ]);
    const { files } = await search("word");
    expect(files[0]?.lines).toMatchObject([{ line: 5, text: "a <word>" }]);
  });

  it("HTML の強調の前後はつなげ、隣の段落とはつなげない", async () => {
    await store.add([
      await write("a.html", "<p>one</p><p>w<b>or</b>d</p><p>two</p>"),
    ]);
    const { files } = await search("word");
    expect(files[0]?.lines.map(({ text }) => text)).toEqual(["one  word  two"]);
    expect((await search("oneword")).files).toEqual([]);
  });

  it("名前だけが合うものも出し、読めないものは知らせる", async () => {
    await store.add([await write("plan.md", "x\n"), await write("b.md")]);
    await unlink(at("b.md"));
    const result = await search("PLAN");
    expect(result.files).toMatchObject([{ name: "plan.md", matches: 0 }]);
    expect(result.unreadable).toEqual([at("b.md")]);
    expect((await search("  ")).files).toEqual([]);
  });

  it("長い行は一致の周りを切り出し、数の上限で打ち切る", async () => {
    await store.add([
      await write("long.md", `${"あ".repeat(500)}word${"い".repeat(500)}\n`),
      await write("many.md", "word\n".repeat(SEARCH_LIMITS.fileMatches + 1)),
    ]);
    const { files, truncated } = await search("word");
    const line = files[0]?.lines[0];
    expect(line?.text).toHaveLength(SEARCH_LIMITS.snippet);
    const range = line?.ranges[0];
    expect(line?.text.slice(range?.start, range?.end)).toBe("word");
    expect(files[1]?.matches).toBe(SEARCH_LIMITS.fileMatches);
    expect(truncated).toBe(true);
  });

  it("1 行に上限を超えて一致するファイルも、上限までを出す", async () => {
    await store.add([
      await write("a.md", "word ".repeat(SEARCH_LIMITS.fileMatches + 1)),
    ]);
    const { files, truncated } = await search("word");
    expect(files[0]?.matches).toBe(SEARCH_LIMITS.fileMatches);
    expect(truncated).toBe(true);
  });

  it("HTML が示した文字コードと、文字参照を読む", async () => {
    // Shift_JIS の「日本」
    const word = Buffer.from([0x93, 0xfa, 0x96, 0x7b]);
    const file = at("sjis.html");
    await writeFile(
      file,
      Buffer.concat([
        Buffer.from('<meta charset="Shift_JIS"><title>'),
        word,
        Buffer.from(" &mdash; &copy;</title><p>"),
        word,
        Buffer.from(" &mdash; b</p>"),
      ]),
    );
    await store.add([file]);
    const { files } = await search("日本 — b");
    expect(files).toMatchObject([{ title: "日本 — ©", matches: 1 }]);
    const text = await readDocumentText(file);
    for (const quote of ["日本 — b", "日本 &mdash; b"])
      expect(
        locateAnchor(text, anchorForQuote(text, quote, "html"))?.start,
      ).toBe(0);
  });
});
