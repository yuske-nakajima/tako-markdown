import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reviewRequest } from "../src/agent.js";
import { anchorAt, locateAnchor } from "../src/anchor.js";
import { CommentStore } from "../src/comment-store.js";
import { dataDirectory } from "../src/data-directory.js";
import { collectImages, viewThread } from "../src/reply.js";
import { followReview, separateArguments } from "../src/review.js";
import { SharedFile } from "../src/shared-file.js";

let root: string;
let file: string;
let store: CommentStore;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tako-markdown-")));
  file = path.join(root, "plan.md");
  await writeFile(file, "# 計画\n\n先に表示を出す。\n");
  store = new CommentStore(path.join(root, "data"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("文章の探し直し", () => {
  const text = "はじめに同じ文です。つぎに同じ文です。おわり";
  const second = text.lastIndexOf("同じ文");
  const anchor = anchorAt(text, { start: second, end: second + 3 });

  it("同じ文が複数あれば、前後の文で選ぶ", () => {
    expect(locateAnchor(text, anchor)).toEqual({
      start: second,
      end: second + 3,
    });
    expect(locateAnchor(`前置き。${text}`, anchor)?.start).toBe(second + 4);
  });

  it("少し直した文は探し、別の文は選ばない", () => {
    const original = "この機能は来月までに公開する予定です。";
    const saved = anchorAt(original, { start: 0, end: original.length });
    expect(
      locateAnchor("前文。この機能は来週までに公開する予定です。後文", saved),
    ).toEqual({ start: 3, end: 22 });
    expect(
      locateAnchor("まったく違う内容の文書がここにある", saved),
    ).toBeNull();
  });
});

it("データの場所を、tako と同じ決め方で探す", () => {
  expect(
    dataDirectory({ TAKO_PLUGIN_DATA: "/a", TAKO_RUNTIME_FILE: "/b/c.json" }),
  ).toBe("/a");
  expect(dataDirectory({ TAKO_RUNTIME_FILE: "/b/c.json" })).toBe(
    path.resolve("/b/data/markdown"),
  );
  expect(dataDirectory({})).toBe(
    path.join(os.homedir(), ".tako/data/markdown"),
  );
});

describe("共有するファイル", () => {
  const counter = () =>
    new SharedFile<{ count: number }>(
      path.join(root, "count.json"),
      () => ({ count: 0 }),
      (value): value is { count: number } =>
        typeof (value as { count?: unknown } | null)?.count === "number",
    );

  it("同時に書いても、どの変更も失わない", async () => {
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        const shared = counter();
        for (let i = 0; i < 5; i += 1)
          await shared.update((value) => {
            value.count += 1;
          });
      }),
    );
    expect(await counter().read()).toEqual({ count: 25 });
  });

  it("途中で止まったプロセスのロックを外し、壊れた中身は消さない", async () => {
    const lock = path.join(root, "count.json.lock");
    await writeFile(lock, "");
    utimesSync(lock, new Date(0), new Date(0));
    await counter().update((value) => {
      value.count = 1;
    });
    await writeFile(path.join(root, "count.json"), "{");
    await expect(
      counter().update((value) => {
        value.count = 2;
      }),
    ).rejects.toThrow("データを読めません");
    expect(await readFile(path.join(root, "count.json"), "utf8")).toBe("{");
  });
});

describe("review コマンド", () => {
  it("- で始まる返事と引用を、オプションと取り違えない", () => {
    expect(
      separateArguments(["reply", "id", "- 直した", "--quote", "- [ ] a"]),
    ).toEqual(["--quote=- [ ] a", "--", "reply", "id", "- 直した"]);
    expect(separateArguments(["a.md", "--once", "--bad"])).toEqual([
      "--once",
      "--bad",
      "--",
      "a.md",
    ]);
    expect(separateArguments(["reply", "id", "--", "--once"])).toEqual([
      "--",
      "reply",
      "id",
      "--once",
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "依頼のコマンドは、名前の中の記号をシェルに読ませない",
    () => {
      const name = "/work/a $(echo x) `echo y` $1 'b'.md";
      const command = reviewRequest(name, "codex")
        .split("\n")
        .find((line) => line.includes(" review '"));
      const quoted = command?.slice(command.indexOf(" review ") + 8);
      expect(
        execFileSync("sh", ["-c", `printf %s ${quoted}`], { encoding: "utf8" }),
      ).toBe(name);
    },
  );

  type Reports = Parameters<Parameters<typeof followReview>[2]["print"]>[0];

  it("返事のないコメントと、続くコメント、外れた文章、終わりを知らせる", async () => {
    const at = { quote: "先に表示を出す。" };
    const user = { kind: "user" } as const;
    const waiting = await store.create(file, at, user, "前から");
    const reports: Reports = [];
    const done = followReview(store, file, {
      session: "s",
      settle: 10,
      print: (added) => reports.push(...added),
    });
    const until = (test: () => void) => vi.waitFor(test, 4000);
    await until(() => expect(reports).toHaveLength(1));
    expect(reports[0]?.threads[0]?.id).toBe(waiting.id);
    expect((await store.get(waiting.id)).deliveredAt).toBeDefined();

    await store.reply(waiting.id, { kind: "agent" }, "返事");
    const next = await store.create(file, null, user, "全体");
    await until(() => expect(reports).toHaveLength(2));
    expect(reports[1]?.threads[0]?.id).toBe(next.id);

    await writeFile(file, "# 別の話\n");
    await until(() => expect(reports).toHaveLength(3));
    expect(reports[2]).toMatchObject({
      event: "unlinked",
      threads: [{ id: waiting.id }],
    });

    const [review] = (await store.read()).reviews;
    await store.finishReview(review?.id ?? "");
    await done;
    expect(reports[3]).toMatchObject({ event: "finished" });
    expect(reports[3]?.threads).toHaveLength(2);

    // 起動し直すと、返事のないものだけをもう一度渡す
    const again: Reports = [];
    await followReview(store, file, {
      session: "s",
      once: true,
      print: (added) => again.push(...added),
    });
    expect(again.map(({ event, threads }) => [event, threads.length])).toEqual([
      ["comment", 1],
      ["unlinked", 1],
    ]);
  });
});

describe("待っているコマンド", () => {
  it("動いていることを示さなくなったら、待っていないとみなす", async () => {
    const other = new CommentStore(path.join(root, "data"));
    const review = await other.startReview(file, "s", undefined);
    expect((await store.read()).reviews).toHaveLength(1);
    const beat = path.join(root, "data/reviews", review.id);
    utimesSync(beat, new Date(0), new Date(0));
    expect((await store.read()).reviews).toEqual([]);
    expect((await other.read()).reviews).toHaveLength(1);
    await other.finishReview(review.id);
    await expect(readFile(beat)).rejects.toThrow();
  });

  it("ほかの会話が待ち始めたことを、レビューの終わりと区別する", async () => {
    const events: string[] = [];
    const follow = (name: string) =>
      followReview(new CommentStore(path.join(root, "data")), file, {
        session: name,
        print: (added) =>
          events.push(...added.map(({ event }) => `${name}: ${event}`)),
      });
    const reviews = async () => (await store.read()).reviews;
    const first = follow("a");
    await vi.waitFor(async () => expect(await reviews()).toHaveLength(1));
    const second = follow("b");
    await first;
    expect(events).toEqual(["a: replaced"]);
    const [review] = await reviews();
    expect(review?.session).toBe("b");
    await store.finishReview(review?.id ?? "");
    await second;
    expect(events).toEqual(["a: replaced", "b: finished"]);
  });

  it("待ち始める前に止められたら終わり、ないファイルは断る", async () => {
    const options = { session: "s", print: () => {} };
    await followReview(store, file, {
      ...options,
      signal: AbortSignal.abort(),
    });
    expect((await store.read()).reviews).toEqual([]);
    const gone = path.join(root, "gone.md");
    await expect(followReview(store, gone, options)).rejects.toThrow(
      "File not found",
    );
    await expect(
      store.create(gone, null, { kind: "agent" }, "x"),
    ).rejects.toThrow("File not found");
  });

  it("once は、外れた文章の知らせだけでは終わらない", async () => {
    const at = { quote: "先に表示を出す。" };
    const lost = await store.create(file, at, { kind: "agent" }, "a");
    await writeFile(file, "# 別の話\n");
    const reports: string[][] = [];
    const done = followReview(store, file, {
      session: "s",
      once: true,
      print: (added) => reports.push(added.map(({ event }) => event)),
    });
    await vi.waitFor(async () =>
      expect((await store.read()).reviews).toHaveLength(1),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reports).toEqual([]);
    await store.reply(lost.id, { kind: "user" }, "b");
    await done;
    expect(reports).toEqual([["comment", "unlinked"]]);
  });
});

describe("コメントの引用と返事", () => {
  it("Markdown の記号を含む引用でも、文章を探す", async () => {
    await writeFile(file, "**先に** `表示` を [出す](a.md)。\n");
    const thread = await store.create(
      file,
      { quote: "**先に** `表示` を [出す](a.md)。" },
      { kind: "agent" },
      "x",
    );
    expect(thread.anchor?.exact).toBe("先に 表示 を 出す。");
  });

  it("行の中の HTML のあとの文も、文字として出す", async () => {
    const thread = await store.create(file, null, { kind: "agent" }, "x");
    for (const tag of ["pre", "code", "script", "style", "kbd"]) {
      thread.comments = [
        {
          id: "c",
          author: { kind: "agent" },
          body: `a <${tag}> <img src=x onerror=alert(1) b`,
          createdAt: 1,
        },
      ];
      const html = viewThread(thread).comments[0]?.html;
      expect(html).toContain("&lt;img");
      expect(html).not.toMatch(/<(?!\/?p>)/);
    }
  });

  it("コードの中の同じ書き方は、画像に置き換えない", async () => {
    const image = path.join(root, "a.png");
    await writeFile(image, Buffer.from("89504e470d0a1a0a00", "hex"));
    const same = `![図](${image})`;
    const body = `\`${same}\`\n\n\`\`\`\n${same}\n\`\`\`\n\n- 項目\n  ${same} 後\n`;
    const result = await collectImages(body);
    expect(result.uploads).toHaveLength(1);
    expect(result.body).toBe(
      body.replace(`  ${same}`, "  ![図](attachment:1)"),
    );
  });
});

it("リンクを通して開いた文書も、同じ文書として扱う", async () => {
  const { symlink } = await import("node:fs/promises");
  await mkdir(path.join(root, "real"));
  await writeFile(path.join(root, "real/a.md"), "a\n");
  await symlink(path.join(root, "real"), path.join(root, "link"));
  await store.create(path.join(root, "link/a.md"), null, { kind: "user" }, "x");
  expect(await store.list(path.join(root, "real/a.md"))).toHaveLength(1);
});
