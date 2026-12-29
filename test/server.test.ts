import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommentStore } from "../src/comment-store.js";
import { Conversations } from "../src/conversations.js";
import { Documents, MAX_DOCUMENT_BYTES } from "../src/documents.js";
import { createHandler } from "../src/handler.js";
import { LayoutFile } from "../src/layout.js";
import type { OpenedDocument } from "../src/messages.js";
import { OpenedFiles } from "../src/opened-files.js";
import { WorkspaceStore } from "../src/workspace-store.js";

let root: string;
let documents: Documents;
let server: Server;
let origin: string;
let comments: CommentStore;
let conversations: Conversations;
let opened: OpenedFiles;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tako-markdown-")));
  await mkdir(path.join(root, "docs/images"), { recursive: true });
  await writeFile(path.join(root, "secret.png"), "outside");
  await writeFile(path.join(root, "docs/plan.md"), "# Plan\n\n**Ship** it\n");
  await writeFile(path.join(root, "docs/other file.md"), "# Other\n");
  await writeFile(path.join(root, "docs/page.html"), "<h1>Page</h1>");
  await writeFile(path.join(root, "docs/images/a.png"), "png");
  await writeFile(path.join(root, "docs/.hidden.png"), "hidden");
  await writeFile(path.join(root, "docs/key.pem"), "key");
  await symlink(
    path.join(root, "secret.png"),
    path.join(root, "docs/link.png"),
  );
  documents = new Documents();
  comments = new CommentStore(path.join(root, "data"));
  opened = new OpenedFiles(path.join(root, "data"));
  conversations = new Conversations(
    path.join(root, "data"),
    async () => ({
      events: [],
      missed: false,
    }),
    async () => true,
  );
  const handle = createHandler({
    documents,
    web: {
      pane: "<title>pane</title>",
      assets: new Map([["document.js", Buffer.from("script")]]),
    },
    layout: new LayoutFile(path.join(root, "data/layout.json")),
    comments,
    conversations,
    workspaces: new WorkspaceStore(path.join(root, "data")),
    opened,
  });
  server = createServer((request, response) => void handle(request, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  documents.close();
  // 応答のあとに続く書き込みが終わってから消す
  await opened.add("/end");
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

const post = (
  route: string,
  body: unknown,
  headers: Record<string, string> = { origin },
) =>
  fetch(`${origin}${route}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

async function open(name: string, place = {}) {
  const response = await post("/open", {
    target: JSON.stringify({ path: path.join(root, name), ...place }),
  });
  return { status: response.status, body: await response.json() };
}

/** fetch は Host を変えられず、パスの .. も畳むので、要求をそのまま送る。 */
const raw = (target: string, headers: Record<string, string> = {}) =>
  new Promise<number | undefined>((resolve, reject) => {
    httpRequest(
      { host: "127.0.0.1", port: new URL(origin).port, path: target, headers },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    )
      .on("error", reject)
      .end();
  });

describe("文書を開く", () => {
  it("Markdown を、行の印とプラグインのスクリプトを付けて返す", async () => {
    const { body } = await open("docs/plan.md");
    expect(body.document).toMatchObject({ name: "plan.md", kind: "markdown" });
    const response = await fetch(
      `${origin}/doc/${body.document.id}/plan.md?theme=dark`,
    );
    const html = await response.text();
    expect(html).toContain('<html data-tako-theme="dark">');
    expect(html).toContain('<h1 data-line="1" id="plan">Plan</h1>');
    expect(html).toContain(`<script defer src="${origin}/assets/document.js">`);
  });

  it("HTML は、書かれたままにスクリプトだけを DOCTYPE の次に足す", async () => {
    const script = `<script defer src="${origin}/assets/document.js"></script>`;
    for (const [before, after] of [
      ["", "<h1>Page</h1>"],
      ["<!-- a --> <!DOCTYPE html>", "<html lang=ja><p>本文</p>"],
      ["\uFEFF<!doctype html>", "<p>a</p>"],
      ["", "<!-- 閉じていない <!doctype html>"],
    ]) {
      await writeFile(path.join(root, "docs/page.html"), `${before}${after}`);
      const { body } = await open("docs/page.html");
      const response = await fetch(
        `${origin}/doc/${body.document.id}/page.html`,
      );
      expect(Buffer.from(await response.arrayBuffer()).toString("utf8")).toBe(
        `${before}${script}${after}`,
      );
    }
  });

  it("HTML が示した文字コードを上書きしない", async () => {
    const type = async (content: Buffer) => {
      await writeFile(path.join(root, "docs/page.html"), content);
      const { body } = await open("docs/page.html");
      const response = await fetch(
        `${origin}/doc/${body.document.id}/page.html`,
      );
      return [
        response.headers.get("content-type"),
        Buffer.from(await response.arrayBuffer()),
      ] as const;
    };
    const [plain] = await type(Buffer.from("<p>a</p>"));
    expect(plain).toBe("text/html; charset=utf-8");
    const [declared] = await type(
      Buffer.from('<meta charset="Shift_JIS"><p>a</p>'),
    );
    expect(declared).toBe("text/html");
    const [marked, content] = await type(
      Buffer.from("\uFEFF<p>a</p>", "utf16le"),
    );
    expect(marked).toBe("text/html");
    expect(content.toString("utf16le")).toMatch(
      /^\uFEFF<script defer src=".*\/assets\/document\.js"><\/script><p>a<\/p>$/,
    );
    const [, big] = await type(
      Buffer.from("\uFEFF<p>a</p>", "utf16le").swap16(),
    );
    expect(big.swap16().toString("utf16le")).toContain("/assets/document.js");
  });

  it("動画の途中からの再生に、求められた範囲だけを返す", async () => {
    await writeFile(path.join(root, "docs/demo.mp4"), "0123456789");
    const { body } = await open("docs/plan.md");
    const range = async (value: string) => {
      const response = await fetch(
        `${origin}/doc/${body.document.id}/demo.mp4`,
        { headers: { range: value } },
      );
      return [
        response.status,
        response.headers.get("content-range"),
        await response.text(),
      ];
    };
    expect(await range("bytes=2-4")).toEqual([206, "bytes 2-4/10", "234"]);
    expect(await range("bytes=7-")).toEqual([206, "bytes 7-9/10", "789"]);
    expect(await range("bytes=-2")).toEqual([206, "bytes 8-9/10", "89"]);
    expect(await range("bytes=20-")).toEqual([416, "bytes */10", ""]);
    expect(await range("lines=1-2")).toEqual([200, null, "0123456789"]);
  });

  it("引用は、元の文と記号を外した文の両方を候補にする", async () => {
    const { body } = await open("docs/plan.md", { quote: "**Ship** it" });
    expect(body.place).toEqual({ quote: ["**Ship** it", "Ship it"] });
    const html = await open("docs/page.html", { quote: "2 * 3 * 4" });
    expect(html.body.place).toEqual({ quote: ["2 * 3 * 4"] });
  });

  it("同じファイルは同じ識別子で開き、最後に開いた順に並べる", async () => {
    const first = await open("docs/plan.md");
    await open("docs/page.html");
    const again = await open("docs/plan.md");
    expect(again.body.document.id).toBe(first.body.document.id);
    const list = (await (
      await fetch(`${origin}/documents`)
    ).json()) as OpenedDocument[];
    expect(list.map(({ name }) => name)).toEqual(["plan.md", "page.html"]);
  });

  it("known を付けると、開いた文書とどれかの一覧にあるファイルだけを開く", async () => {
    const store = new WorkspaceStore(path.join(root, "data"));
    const file = (name: string) => path.join(root, "docs", name);
    const known = async (name: string) =>
      (await post("/open", { target: file(name), known: true })).status;
    expect(await known("plan.md")).toBe(403);
    await open("docs/plan.md");
    expect(await known("plan.md")).toBe(200);
    const other = await store.create("Other");
    await store.add([file("page.html")], { workspace: other.id, limit: null });
    expect((await store.read()).active).not.toBe(other.id);
    expect(await known("page.html")).toBe(200);
    expect(await known("other file.md")).toBe(403);
    // 最近の文書から外れても、開いたことは残る
    await opened.add(file("other file.md"));
    for (let count = 0; count < 25; count += 1)
      await opened.add(`/${count}.md`);
    expect(await opened.read()).not.toContain(file("other file.md"));
    expect(await known("other file.md")).toBe(200);
    // 開いたことの記録が壊れていても、一覧にあれば開ける
    await writeFile(file("listed.md"), "# Listed\n");
    await store.add([file("listed.md")], { workspace: other.id, limit: null });
    const record = path.join(root, "data/opened.json");
    const before = await readFile(record);
    await writeFile(record, "{");
    expect(await known("listed.md")).toBe(200);
    await writeFile(record, before);
  });

  it("開けないものを、理由の符号で断る", async () => {
    await writeFile(
      path.join(root, "docs/big.md"),
      Buffer.alloc(MAX_DOCUMENT_BYTES + 1, "a"),
    );
    await mkdir(path.join(root, "docs/directory.md"));
    const code = async (target: string) =>
      (await (await post("/open", { target })).json()).code;
    expect(await code(path.join(root, "docs/none.md"))).toBe("not-found");
    expect(await code(path.join(root, "docs/directory.md"))).toBe("not-found");
    expect(await code(path.join(root, "docs/key.pem"))).toBe("unsupported");
    expect(await code(path.join(root, "docs/big.md"))).toBe("too-large");
    expect(await code("docs/plan.md")).toBe("not-absolute");
    expect(await code("{")).toBe("invalid");
  });

  // 管理者は、権限のないファイルも読める
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "読む権限のないファイルを断り、開いたあとなら枠に理由を返す",
    async () => {
      const { body } = await open("docs/plan.md");
      await chmod(path.join(root, "docs/plan.md"), 0);
      expect(await open("docs/plan.md")).toMatchObject({
        status: 422,
        body: { code: "unreadable" },
      });
      const page = `${origin}/doc/${body.document.id}/plan.md`;
      expect((await fetch(page)).headers.get("content-type")).toContain("json");
      const framed = await fetch(page, {
        headers: { "sec-fetch-dest": "iframe" },
      });
      expect(framed.status).toBe(500);
      expect(framed.headers.get("content-security-policy")).toMatch(
        /^sandbox allow-scripts allow-forms;/,
      );
      expect(await framed.text()).toContain('data-tako-error="failed"');
    },
  );

  it("文書の中のリンクを、文書のある場所から開く", async () => {
    const { body } = await open("docs/plan.md");
    const link = async (href: string) => {
      const response = await post("/open-link", {
        from: body.document.id,
        href,
      });
      return response.json();
    };
    expect(await link("./other%20file.md#%E7%9B%AE%E7%9A%84")).toMatchObject({
      document: { name: "other file.md" },
      place: { fragment: "目的" },
    });
    expect(await link("%")).toMatchObject({ code: "invalid" });
    expect(await link("images/a.png")).toMatchObject({ code: "unsupported" });
  });
});

describe("安全", () => {
  it("文書には、直接開いてもオリジンを持たせない", async () => {
    for (const name of ["plan.md", "page.html", "images/a.png"]) {
      const { body } = await open("docs/plan.md");
      const response = await fetch(`${origin}/doc/${body.document.id}/${name}`);
      expect(response.status, name).toBe(200);
      const policy = response.headers.get("content-security-policy");
      expect(policy, name).toMatch(/^sandbox allow-scripts allow-forms;/);
      expect(policy, name).not.toContain("allow-same-origin");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("Markdown では、プラグインのスクリプトだけを許す", async () => {
    const { body } = await open("docs/plan.md");
    const response = await fetch(`${origin}/doc/${body.document.id}/plan.md`);
    const policy = response.headers.get("content-security-policy");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`script-src ${origin}/assets/;`);
  });

  it("オリジンのない文書に、スクリプトとスタイルだけを読ませる", async () => {
    await writeFile(path.join(root, "docs/app.js"), "export {}");
    await writeFile(path.join(root, "docs/app.css"), "p {}");
    await writeFile(path.join(root, "docs/data.json"), "{}");
    const { body } = await open("docs/page.html");
    const get = (name: string) =>
      fetch(`${origin}/doc/${body.document.id}/${name}`);
    for (const name of ["app.js", "app.css"])
      expect((await get(name)).headers.get("access-control-allow-origin")).toBe(
        "null",
      );
    for (const name of ["page.html", "plan.md", "images/a.png"])
      expect((await get(name)).headers.get("access-control-allow-origin")).toBe(
        null,
      );
    expect((await get("data.json")).status).toBe(404);
  });

  it("オリジンのない文書と、ほかのサイトからの操作を断る", async () => {
    const target = path.join(root, "docs/plan.md");
    for (const headers of [
      {},
      { origin: "null" },
      { origin: "https://evil.example" },
      { origin: "http://127.0.0.1:1" },
    ] as Record<string, string>[]) {
      expect((await post("/open", { target }, headers)).status).toBe(403);
      expect(
        (await post("/open-link", { from: "x", href: "a.md" }, headers)).status,
      ).toBe(403);
    }
    expect(documents.list()).toEqual([]);
  });

  it("手元のものではない Host を断る", async () => {
    expect(await raw("/documents", { host: "evil.example" })).toBe(403);
    expect(await raw("/documents", { host: "127.0.0.1.evil.example" })).toBe(
      403,
    );
    expect(await raw("/documents")).toBe(200);
  });

  it("文書のディレクトリーの外と、隠しファイルと、知らない種類を返さない", async () => {
    const { body } = await open("docs/plan.md");
    const base = `/doc/${body.document.id}`;
    expect(await raw(`${base}/images/a.png`)).toBe(200);
    for (const name of [
      "../secret.png",
      "..%2Fsecret.png",
      "%2Fetc%2Fhosts",
      "link.png",
      ".hidden.png",
      "key.pem",
      "images",
      "none.png",
      "a%00.png",
      "",
    ])
      expect(await raw(`${base}/${name}`), name).toBe(404);
    expect(await raw("/doc/unknown/plan.md")).toBe(404);
    expect(await raw(`${base}/%`)).toBe(400);
  });
});

describe("変更の知らせ", () => {
  const next = () =>
    new Promise<OpenedDocument>((resolve) => {
      const stop = documents.onChange((document) => {
        stop();
        resolve(document);
      });
    });

  it("書き換えと、別名で書いてからの置き換えを知らせる", async () => {
    const file = path.join(root, "docs/plan.md");
    const opened = await documents.open(file);
    const written = next();
    await writeFile(file, "# Changed\n");
    const first = await written;
    expect(first.id).toBe(opened.id);
    expect(first.version).not.toBe(opened.version);

    const replaced = next();
    await writeFile(`${file}.tmp`, "# Replaced again\n");
    await rename(`${file}.tmp`, file);
    expect((await replaced).version).not.toBe(first.version);
  });

  it("変わった文書を開き直したときも、ほかの画面に知らせる", async () => {
    const file = path.join(root, "docs/plan.md");
    await documents.open(file);
    const changed = next();
    await writeFile(file, "# Changed\n");
    const opened = await documents.open(file);
    expect((await changed).version).toBe(opened.version);
  });

  it("シンボリックリンクの指す先の変更を知らせる", async () => {
    await symlink(
      path.join(root, "docs/plan.md"),
      path.join(root, "docs/alias.md"),
    );
    await documents.open(path.join(root, "docs/alias.md"));
    const linked = next();
    await writeFile(path.join(root, "docs/plan.md"), "# Changed\n");
    expect((await linked).name).toBe("alias.md");
  });

  it("付け替えたシンボリックリンクの、変わった指す先も追う", async () => {
    const link = path.join(root, "docs/alias.md");
    await mkdir(path.join(root, "moved"));
    await writeFile(path.join(root, "moved/plan.md"), "# Moved\n");
    await symlink(path.join(root, "docs/plan.md"), link);
    await documents.open(link);
    const relinked = next();
    await symlink(path.join(root, "moved/plan.md"), `${link}.tmp`);
    await rename(`${link}.tmp`, link);
    await relinked;
    const changed = next();
    await writeFile(path.join(root, "moved/plan.md"), "# Changed\n");
    expect((await changed).name).toBe("alias.md");
  });

  it("途中のディレクトリーのリンクの付け替えも追う", async () => {
    const link = path.join(root, "current");
    await mkdir(path.join(root, "moved"));
    await writeFile(path.join(root, "moved/plan.md"), "# Moved\n");
    await symlink(path.join(root, "docs"), link);
    await documents.open(path.join(link, "plan.md"));
    const changed = next();
    await symlink(path.join(root, "moved"), `${link}.tmp`);
    await rename(`${link}.tmp`, link);
    expect((await changed).path).toBe(path.join(link, "plan.md"));
  });

  it("ディレクトリーごと作り直されても、追い続ける", async () => {
    const directory = path.join(root, "dist");
    const file = path.join(directory, "index.html");
    await mkdir(directory);
    await writeFile(file, "first");
    await documents.open(file);
    rmSync(directory, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const rebuilt = next();
    await mkdir(directory);
    await writeFile(file, "second build");
    const { version } = await rebuilt;
    const changed = next();
    await writeFile(file, "third");
    expect((await changed).version).not.toBe(version);
  });

  it("同じファイルを同時に開いても、1 つにまとめる", async () => {
    const file = path.join(root, "docs/plan.md");
    const [first, second] = await Promise.all([
      documents.open(file),
      documents.open(file),
    ]);
    expect(first.id).toBe(second.id);
    expect(documents.list()).toHaveLength(1);
  });

  // 濁点の分かれ方が違う名前で同じファイルを開けるのは、macOS のファイルシステムだけ
  it.runIf(process.platform === "darwin")(
    "濁点の分かれ方が違う名前も追う",
    async () => {
      const file = path.join(root, "docs/資料ガ.md".normalize("NFD"));
      await writeFile(file, "a");
      await documents.open(path.join(root, "docs/資料ガ.md".normalize("NFC")));
      const changed = next();
      await writeFile(file, "changed");
      expect((await changed).kind).toBe("markdown");
    },
  );
});

describe("チェックの書き戻し", () => {
  const source = "# T\n\n- [ ] a\n- [x] b\n\n```\n- [ ] コード\n```\n";
  const revisionOf = async (id: string) => {
    const html = await (await fetch(`${origin}/doc/${id}/plan.md`)).text();
    return /data-revision="(\w+)"/.exec(html)?.[1];
  };

  it("印だけを変え、続けて変えられる revision を返す", async () => {
    const file = path.join(root, "docs/plan.md");
    await writeFile(file, source);
    await chmod(file, 0o640);
    const { body } = await open("docs/plan.md");
    const { id } = body.document;
    const revision = await revisionOf(id);
    const first = await post("/task", {
      id,
      index: 0,
      checked: true,
      revision,
    });
    expect(first.status).toBe(200);
    const second = await post("/task", {
      id,
      index: 1,
      checked: false,
      revision: (await first.json()).revision,
    });
    expect(second.status).toBe(200);
    expect(await readFile(file, "utf8")).toBe(
      source.replace("[ ] a", "[x] a").replace("[x] b", "[ ] b"),
    );
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it("表示したあとに変わったファイルと、HTML には書かない", async () => {
    const file = path.join(root, "docs/plan.md");
    await writeFile(file, source);
    const { body } = await open("docs/plan.md");
    const { id } = body.document;
    const revision = await revisionOf(id);
    await writeFile(file, `${source}追記\n`);
    const stale = await post("/task", {
      id,
      index: 0,
      checked: true,
      revision,
    });
    expect(stale.status).toBe(409);
    expect(await readFile(file, "utf8")).toBe(`${source}追記\n`);
    const page = (await open("docs/page.html")).body.document.id;
    const html = await post("/task", {
      id: page,
      index: 0,
      checked: true,
      revision,
    });
    expect(html.status).toBe(400);
  });
});

it("見せ方の設定を保存し、渡していない項目と形の違う項目は変えない", async () => {
  const read = async () => (await fetch(`${origin}/layout`)).json();
  const initial = await read();
  await post("/layout", { readable: false, toc: true });
  await post("/layout", { view: "folders", filesWidth: 300 });
  const saved = {
    ...initial,
    readable: false,
    toc: true,
    view: "folders",
    filesWidth: 300,
  };
  expect(await read()).toEqual(saved);
  await post("/layout", { readable: 1, view: "x", filesWidth: 1, other: 1 });
  expect(await read()).toEqual(saved);
});

it("開いた文書を覚え、一覧を画面と書き出しで返す", async () => {
  await open("docs/plan.md");
  await open("docs/page.html");
  const plan = path.join(root, "docs/plan.md");
  await expect
    .poll(() => opened.read())
    .toEqual([path.join(root, "docs/page.html"), plan]);
  await post("/workspaces/create", { name: "資料 (1)" });
  expect(await (await post("/workspaces/add", { path: plan })).json()).toEqual({
    added: 1,
    existing: 0,
    skipped: [],
  });
  const refused = await post("/workspaces/add", { path: "plan.md" });
  expect([refused.status, (await refused.json()).code]).toEqual([
    422,
    "not-absolute",
  ]);
  const crossed = await post("/workspaces/add", { path: plan }, {});
  expect(crossed.status).toBe(403);
  const list = await fetch(`${origin}/workspaces/export`);
  expect(list.headers.get("content-disposition")).toBe(
    "attachment; filename*=UTF-8''%E8%B3%87%E6%96%99%20%281%29.json",
  );
  expect(await list.json()).toMatchObject({ entries: [{ path: plan }] });
  const found = await fetch(`${origin}/search?query=ship`);
  expect(await found.json()).toMatchObject({ files: [{ matches: 1 }] });
});

describe("コメント", () => {
  const PNG = Buffer.from("89504e470d0a1a0a00", "hex").toString("base64");
  const view = async (id: string) =>
    (await fetch(`${origin}/comments?document=${id}`)).json();

  it("画面のコメントを保存し、返事を安全な HTML で返す", async () => {
    const { body } = await open("docs/plan.md");
    const { id } = body.document;
    const created = await post("/comments/create", {
      document: id,
      anchor: { exact: "Ship it", prefix: "Plan", suffix: "" },
      text: "なぜ？ <b>",
      images: [{ name: "a.png", type: "image/png", data: PNG }],
    });
    expect(created.status).toBe(200);
    const { thread, comment, message } = await created.json();
    expect(message).toContain(thread);
    expect(message).toContain('"Ship it"');
    let seen = await view(id);
    expect(seen.threads).toMatchObject([
      {
        id: thread,
        delivery: "waiting",
        unread: false,
        comments: [{ author: "user", text: "なぜ？ <b>", html: null }],
      },
    ]);
    const { file } = seen.threads[0].comments[0].images[0];
    const image = await fetch(`${origin}/comment-images/${file}`);
    expect(image.headers.get("content-type")).toBe("image/png");

    await post("/comments/delivered", { thread, comment: "ほかのコメント" });
    seen = await view(id);
    expect(seen.threads[0].delivery).toBe("waiting");
    await post("/comments/delivered", { thread, comment });
    seen = await view(id);
    expect(seen.threads[0].delivery).toBe("thinking");
    expect(seen.files).toMatchObject([{ open: 1, thinking: true }]);

    await comments.reply(
      thread,
      { kind: "agent", client: "claude" },
      "**はい** <img src=x onerror=alert(1)> [x](javascript:alert(1)) ![外](https://example.com/a.png)",
    );
    seen = await view(id);
    expect(seen.threads[0]).toMatchObject({ delivery: null, unread: true });
    const { html } = seen.threads[0].comments[1];
    expect(html).toContain("<strong>はい</strong>");
    expect(html).not.toMatch(/<img|<a /);
    await post("/comments/see", { thread });
    await post("/comments/resolve", { thread });
    seen = await view(id);
    expect(seen.threads[0]).toMatchObject({ unread: false, resolved: true });
    expect(seen.files).toMatchObject([{ open: 0, resolved: 1, unread: 0 }]);
  });

  it("待っているコマンドがあるかを、書いたあとに確かめて返す", async () => {
    const { body } = await open("docs/plan.md");
    const write = async () =>
      (
        await post("/comments/create", {
          document: body.document.id,
          text: "a",
        })
      ).json();
    expect(await write()).toMatchObject({ reviewing: false });
    const { id } = await comments.startReview(
      body.document.path,
      "s",
      undefined,
    );
    expect(await write()).toMatchObject({ reviewing: true });
    await comments.finishReview(id);
  });

  it("消えた文書のコメントを、まとめて片付けられる", async () => {
    const { body } = await open("docs/plan.md");
    const { id, path: file } = body.document;
    await comments.create(file, null, { kind: "agent" }, "a");
    expect((await view(id)).files).toMatchObject([
      { missing: false, unread: 1 },
    ]);
    await unlink(file);
    const { files } = await view(id);
    expect(files).toMatchObject([{ missing: true, unread: 1 }]);
    await post("/comments/resolve-file", { path: files[0].path });
    expect((await view(id)).files).toMatchObject([{ open: 0, unread: 0 }]);
  });

  it("形の違うコメントと、ほかのサイトからのコメントを断る", async () => {
    const { body } = await open("docs/plan.md");
    const { id } = body.document;
    const status = async (value: object, headers?: Record<string, string>) =>
      (
        await post(
          "/comments/create",
          { document: id, text: "a", ...value },
          headers,
        )
      ).status;
    expect(await status({ anchor: { exact: "" } })).toBe(400);
    expect(await status({ document: "none" })).toBe(404);
    expect(await status({ text: " " })).toBe(422);
    expect(
      await status({
        images: [{ name: "a.png", type: "image/png", data: "AAAA" }],
      }),
    ).toBe(422);
    expect(await status({}, { origin: "null" })).toBe(403);
    expect((await view(id)).threads).toEqual([]);
  });
});

describe("文書の会話", () => {
  it("書いた文と、会話を始める場所と名前を返す", async () => {
    await mkdir(path.join(root, ".git"));
    const { body } = await open("docs/plan.md");
    const response = await post("/chat/compose", {
      document: body.document.id,
      text: " なぜ？ ",
    });
    const { message, conversation, isNewFolder } = await response.json();
    expect(isNewFolder).toBe(true);
    expect(message).toMatch(/plan\.md in the Markdown pane\..*\n\nなぜ？$/);
    expect(conversation).toEqual({
      key: path.join(root, "docs/plan.md"),
      cwd: root,
      title: "Plan",
    });
  });

  it("空の文、ほかのサイト、形の違うセッションを断る", async () => {
    const { body } = await open("docs/plan.md");
    const document = body.document.id;
    expect((await post("/chat/compose", { document, text: " " })).status).toBe(
      400,
    );
    const key = path.join(root, "docs/plan.md");
    expect((await post("/chat/link", { key, session: "../s1" })).status).toBe(
      400,
    );
    expect(
      (
        await post(
          "/chat/link",
          { key, session: "s1" },
          { origin: "http://127.0.0.1:1" },
        )
      ).status,
    ).toBe(403);
  });

  it("結び付けた会話の様子を返す", async () => {
    const { body } = await open("docs/plan.md");
    const view = async () =>
      (await fetch(`${origin}/chat?document=${body.document.id}`)).json();
    expect(await view()).toMatchObject({ session: null, entries: [] });
    const key = path.join(root, "docs/plan.md");
    await post("/chat/link", { key, session: "s1" });
    await conversations.receive({
      takoInstanceId: "t1",
      takoUrl: "http://127.0.0.1:1",
      sessionId: "s1",
      seq: 1,
      at: 1,
      kind: "message",
      role: "assistant",
      text: "**はい** <img src=x>",
      images: 0,
    });
    const { session, entries } = await view();
    expect(session).toBe("s1");
    expect(entries[0].html).toBe(
      "<p><strong>はい</strong> &lt;img src=x&gt;</p>\n",
    );
  });
});
