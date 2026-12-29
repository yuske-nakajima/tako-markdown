import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  PluginEvent,
  PluginEventBacklog,
  PluginEventBody,
} from "@yuske-nakajima/tako-plugin-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatMessage, commentMessage, readMessage } from "../src/agent.js";
import type { Thread } from "../src/comments.js";
import { Conversations, conversationOf } from "../src/conversations.js";
import { isTakoRunning } from "../src/data-directory.js";

const KEY = "/work/plan.md";
let root: string;
let backlog: PluginEvent[];
const readEvents = vi.fn(
  async (
    origin: { sessionId: string; takoInstanceId: string },
    after: number,
  ): Promise<PluginEventBacklog> => ({
    events: backlog.filter(
      (event) =>
        event.sessionId === origin.sessionId &&
        event.takoInstanceId === origin.takoInstanceId &&
        event.seq > after,
    ),
    missed: false,
  }),
);
const isRunning = vi.fn(async () => true);
let conversations: Conversations;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "tako-chat-")));
  backlog = [];
  readEvents.mockClear();
  conversations = new Conversations(root, readEvents, isRunning);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const event = (
  seq: number,
  body: PluginEventBody,
  { sessionId = "s1", instance = "t1" } = {},
): PluginEvent => ({
  ...body,
  takoInstanceId: instance,
  takoUrl: "http://127.0.0.1:1",
  sessionId,
  seq,
  at: seq,
});
const started: PluginEventBody = { kind: "turn", event: "started" };
const ended: PluginEventBody = { kind: "turn", event: "ended" };
const says = (text: string): PluginEventBody => ({
  kind: "message",
  role: "assistant",
  text,
  images: 0,
});
const texts = async () =>
  (await conversations.view(KEY)).entries.map((entry) =>
    entry.kind === "assistant"
      ? entry.html.trim()
      : entry.kind === "user"
        ? entry.text
        : `${entry.name} ${entry.detail} ${entry.state}`,
  );

describe("Conversations", () => {
  it("結び付ける前に届いたイベントを、結び付けたときに読む", async () => {
    backlog = [event(1, started), event(2, says("a"))];
    for (const item of backlog) await conversations.receive(item);
    expect(readEvents).not.toHaveBeenCalled();
    await conversations.link(KEY, "s1");
    expect(await texts()).toEqual(["<p>a</p>"]);
    expect((await conversations.view(KEY)).state).toBe("working");
    await conversations.receive(event(3, ended));
    expect((await conversations.view(KEY)).state).toBe("idle");
  });

  it("重なったイベントを捨て、飛んだ分を読み直す", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, says("a")));
    await conversations.receive(event(1, says("a")));
    backlog = [event(2, says("b")), event(3, says("c")), event(4, says("d"))];
    await conversations.receive(event(3, says("c")));
    await conversations.receive(event(4, says("d")));
    expect(await texts()).toEqual([
      "<p>a</p>",
      "<p>b</p>",
      "<p>c</p>",
      "<p>d</p>",
    ]);
  });

  it("tako を起動し直して番号が 1 に戻っても受け取る", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, says("a")));
    await conversations.receive(event(2, says("b")));
    await conversations.receive(event(1, says("c"), { instance: "t2" }));
    expect(await texts()).toEqual(["<p>a</p>", "<p>b</p>", "<p>c</p>"]);
  });

  it("ツールの引数、許可待ち、結果を 1 つにまとめる", async () => {
    await conversations.link(KEY, "s1");
    const tool = { kind: "tool", toolUseId: "u1", name: "Read" } as const;
    await conversations.receive(event(1, { ...tool, event: "started" }));
    await conversations.receive(
      event(2, {
        kind: "tool-input",
        toolUseId: "u1",
        input: { file_path: KEY },
      }),
    );
    await conversations.receive(event(3, { ...tool, event: "waiting" }));
    expect((await conversations.view(KEY)).state).toBe("waiting");
    expect(await texts()).toEqual([`Read ${KEY} waiting`]);
    await conversations.receive(
      event(4, { ...tool, event: "ended", result: "denied" }),
    );
    expect((await conversations.view(KEY)).state).toBe("working");
    expect(await texts()).toEqual([`Read ${KEY} denied`]);
  });

  describe("サーバーを起動し直したとき", () => {
    const tool = { kind: "tool", toolUseId: "u1", name: "Bash" } as const;
    const waiting = [
      event(1, started),
      event(2, { ...tool, event: "started" }),
      event(3, { ...tool, event: "waiting" }),
    ];
    beforeEach(async () => {
      await conversations.link(KEY, "s1");
      for (const item of waiting) await conversations.receive(item);
      backlog = [...waiting];
      conversations = new Conversations(root, readEvents, isRunning);
    });

    it("同じ tako が動いていれば、許可待ちのまま続ける", async () => {
      expect((await conversations.view(KEY)).state).toBe("waiting");
      expect(await texts()).toEqual(["Bash  waiting"]);
      expect(readEvents).toHaveBeenCalledTimes(1);
    });

    it("止まっていた間のことを読む", async () => {
      backlog.push(
        event(4, { ...tool, event: "ended", result: "success" }),
        event(5, ended),
      );
      expect((await conversations.view(KEY)).state).toBe("idle");
      expect(await texts()).toEqual(["Bash  success"]);
    });

    it("読み直しに失敗したら、次の機会に読み直す", async () => {
      readEvents.mockRejectedValueOnce(new Error("timeout"));
      expect((await conversations.view(KEY)).state).toBe("idle");
      expect((await conversations.view(KEY)).state).toBe("waiting");
    });

    it("覚えていた tako が動いていなければ、呼ばずに中断にする", async () => {
      isRunning.mockResolvedValueOnce(false);
      expect((await conversations.view(KEY)).state).toBe("idle");
      expect(readEvents).not.toHaveBeenCalled();
    });

    it("受け取ったイベントを読み直しで先に読んでも、知らせる", async () => {
      const last = event(4, ended);
      backlog.push(last);
      const listener = vi.fn();
      conversations.watch(listener);
      await conversations.receive(last);
      expect(listener).toHaveBeenCalled();
      expect((await conversations.view(KEY)).state).toBe("idle");
    });

    it("tako も止まっていたら、中断にする", async () => {
      readEvents.mockResolvedValueOnce({ events: [], missed: true });
      expect((await conversations.view(KEY)).state).toBe("idle");
      expect(await texts()).toEqual(["Bash  stopped"]);
    });
  });

  it("会話を始めたことのないフォルダーかどうかを返す", async () => {
    const isNew = async (key: string) =>
      (await conversations.address(key, "a")).isNewFolder;
    expect(await isNew(KEY)).toBe(true);
    await conversations.link(KEY, "s1");
    expect(await isNew(KEY)).toBe(false);
    expect(await isNew("/work/other.md")).toBe(false);
    expect(await isNew("/elsewhere/a.md")).toBe(true);
  });

  it("続きの会話でも、フォルダーが変わったら確かめる", async () => {
    await mkdir(path.join(root, "proj/docs"), { recursive: true });
    const key = path.join(root, "proj/docs/a.md");
    await writeFile(key, "a");
    await conversations.link(key, "s1");
    await mkdir(path.join(root, "proj/.git"));
    expect((await conversations.address(key, "a")).isNewFolder).toBe(true);
    await conversations.link(key, "s1");
    expect((await conversations.address(key, "a")).isNewFolder).toBe(false);
  });

  it("覚えたフォルダーを読めなくても、送る文を返す", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    await writeFile(path.join(root, "conversations.json"), "{");
    expect(await conversations.address(KEY, "a")).toMatchObject({
      message: "a",
      isNewFolder: true,
    });
  });

  it("文書の会話でないセッションの中身は残さない", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, says("x"), { sessionId: "s2" }));
    expect(await texts()).toEqual([]);
    expect(await conversations.view("/work/other.md")).toEqual({
      session: null,
      state: "idle",
      entries: [],
    });
  });

  it("別のセッションで始め直したら、前の様子を消す", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, says("a")));
    await conversations.link(KEY, "s2");
    expect(await texts()).toEqual([]);
    await conversations.receive(event(1, says("b"), { sessionId: "s2" }));
    expect(await texts()).toEqual(["<p>b</p>"]);
  });

  it("読み直せなくても、届いたイベントは残す", async () => {
    await conversations.link(KEY, "s1");
    readEvents.mockRejectedValueOnce(new Error("gone"));
    await conversations.receive(event(5, says("e")));
    expect(await texts()).toEqual(["<p>e</p>"]);
  });
});

it("tako の記録と、識別子とポートが同じときだけ、動いているとみなす", async () => {
  const file = path.join(root, "server.json");
  const env = { TAKO_RUNTIME_FILE: file };
  const origin = { takoInstanceId: "t1", takoUrl: "http://127.0.0.1:123" };
  expect(await isTakoRunning(origin, env)).toBe(false);
  await writeFile(file, JSON.stringify({ instanceId: "t1", port: 123 }));
  expect(await isTakoRunning(origin, env)).toBe(true);
  await writeFile(file, JSON.stringify({ instanceId: "t1", port: 124 }));
  expect(await isTakoRunning(origin, env)).toBe(false);
  await writeFile(file, JSON.stringify({ instanceId: "t2", port: 123 }));
  expect(await isTakoRunning(origin, env)).toBe(false);
});

describe("conversationOf", () => {
  it("git のリポジトリーの直下か、なければ文書のフォルダーで始める", async () => {
    await mkdir(path.join(root, "repo/docs"), { recursive: true });
    await writeFile(path.join(root, "repo/docs/a.md"), "# 設計\n");
    const key = path.join(root, "repo/docs/a.md");
    expect(await conversationOf(key)).toEqual({
      key,
      cwd: path.join(root, "repo/docs"),
      title: "設計",
    });
    // worktree では、.git がファイルになる
    await writeFile(path.join(root, "repo/.git"), "gitdir: x");
    expect((await conversationOf(key)).cwd).toBe(path.join(root, "repo"));
  });
});

describe("readMessage", () => {
  it("入力欄の文から、書いたものと画像の数を取り出す", () => {
    expect(readMessage(chatMessage(KEY, "a\n\nb", ["/x/1.png"]))).toEqual({
      text: "a\n\nb",
      images: 1,
    });
  });

  it("コメントの文から、書いたものとスレッドを取り出す", () => {
    const thread: Thread = {
      id: "ab12",
      path: KEY,
      anchor: { exact: "Comment: 引用\n次", prefix: "", suffix: "" },
      resolved: false,
      createdAt: 1,
      comments: [
        {
          id: "c1",
          author: { kind: "user" },
          body: "なぜ？\nComment: 2",
          createdAt: 1,
        },
      ],
    };
    expect(readMessage(commentMessage(thread))).toEqual({
      text: "なぜ？\nComment: 2",
      images: 0,
      thread: "ab12",
    });
  });

  it("tako の会話で直接書いた文は、そのまま返す", () => {
    expect(readMessage("Comment: hi")).toEqual({
      text: "Comment: hi",
      images: 0,
    });
  });
});
