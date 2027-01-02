import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  PluginEvent,
  PluginEventBacklog,
  PluginEventBody,
} from "@yuske-nakajima/tako-plugin-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversations, conversationOf } from "../src/conversations.js";
import { isTakoRunning } from "../src/data-directory.js";
import { readTitle } from "../src/document-text.js";

vi.mock("../src/document-text.js", { spy: true });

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
const tool = { kind: "tool", toolUseId: "u1", name: "Bash" } as const;
const asks: PluginEventBody = { ...tool, event: "waiting" };
const stateOf = async (key = KEY) => (await conversations.view(key)).state;

describe("Conversations", () => {
  it("結び付ける前に届いたイベントを、結び付けたときに読む", async () => {
    backlog = [event(1, started), event(2, says("a"))];
    for (const item of backlog) await conversations.receive(item);
    expect(readEvents).not.toHaveBeenCalled();
    await conversations.link(KEY, "s1");
    expect(await stateOf()).toBe("working");
    await conversations.receive(event(3, ended));
    expect(await stateOf()).toBe("idle");
  });

  it("重なったイベントを捨て、飛んだ分を読み直す", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, started));
    await conversations.receive(event(2, ended));
    await conversations.receive(event(1, started));
    expect(await stateOf()).toBe("idle");
    backlog = [event(3, started), event(4, asks), event(5, says("a"))];
    await conversations.receive(event(5, says("a")));
    expect(await stateOf()).toBe("waiting");
  });

  it("tako を起動し直して番号が 1 に戻っても受け取る", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, started));
    await conversations.receive(event(2, ended));
    await conversations.receive(event(1, started, { instance: "t2" }));
    expect(await stateOf()).toBe("working");
  });

  it("許可を待っているツールが残る間は、許可待ちにする", async () => {
    await conversations.link(KEY, "s1");
    const other = { ...tool, toolUseId: "u2" };
    await conversations.receive(event(1, { ...tool, event: "started" }));
    expect(await stateOf()).toBe("working");
    await conversations.receive(event(2, asks));
    await conversations.receive(event(3, { ...other, event: "waiting" }));
    await conversations.receive(
      event(4, { ...tool, event: "ended", result: "denied" }),
    );
    expect(await stateOf()).toBe("waiting");
    await conversations.receive(
      event(5, { ...other, event: "ended", result: "success" }),
    );
    expect(await stateOf()).toBe("working");
  });

  it("返事の途中で考えや文の区間が終わっても、状態を変えない", async () => {
    await conversations.link(KEY, "s1");
    const section: PluginEventBody = {
      kind: "turn",
      event: "section",
      section: "thinking",
      startedAt: 1,
      endedAt: 2,
    };
    await conversations.receive(event(1, started));
    await conversations.receive(event(2, section));
    expect(await stateOf()).toBe("working");
    await conversations.receive(event(3, asks));
    await conversations.receive(event(4, section));
    expect(await stateOf()).toBe("waiting");
  });

  it("様子を見るときと結び付けるときは、文書の中身を読まない", async () => {
    vi.mocked(readTitle).mockClear();
    await conversations.link(KEY, "s1");
    await conversations.view(KEY);
    expect(readTitle).not.toHaveBeenCalled();
  });

  it("答えないまま返事が終わった許可を、次の返事に持ち越さない", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, started));
    await conversations.receive(event(2, asks));
    await conversations.receive(event(3, ended));
    await conversations.receive(event(4, started));
    expect(await stateOf()).toBe("working");
  });

  it("イベントが届かない会話でも、残っていた文を消し、待っている許可は残す", async () => {
    const file = path.join(root, "conversations/s9.json");
    const broken = path.join(root, "conversations/s8.json");
    await mkdir(path.dirname(file), { recursive: true });
    const cursor = { instance: "t1", url: "http://127.0.0.1:1", seq: 1 };
    const waiting = { kind: "tool", id: "u1", state: "waiting" };
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        cursor,
        isWorking: true,
        entries: [{ kind: "user", at: 1, text: "secret" }, waiting],
      }),
    );
    await writeFile(broken, "{");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await conversations.forgetMessages();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      version: 1,
      cursor,
      isWorking: true,
      entries: [waiting],
    });
    expect(await readFile(broken, "utf8")).toBe("{");
  });

  it("会話の記録がまだなくても、文を消す処理は失敗しない", async () => {
    await expect(conversations.forgetMessages()).resolves.toBeUndefined();
  });

  it("会話の文を残さず、残っていた文も消す", async () => {
    await conversations.link(KEY, "s1");
    const file = path.join(root, "conversations/s1.json");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        cursor: { instance: "t1", url: "http://127.0.0.1:1", seq: 1 },
        isWorking: false,
        entries: [
          { kind: "assistant", at: 1, text: "secret" },
          { kind: "tool", at: 1, id: "u0", name: "Bash", state: "success" },
        ],
      }),
    );
    await conversations.receive(event(2, says("secret")));
    expect(await stateOf()).toBe("idle");
    expect(await readFile(file, "utf8")).not.toContain("secret");
  });

  describe("サーバーを起動し直したとき", () => {
    const waiting = [
      event(1, started),
      event(2, { ...tool, event: "started" }),
      event(3, asks),
    ];
    beforeEach(async () => {
      await conversations.link(KEY, "s1");
      for (const item of waiting) await conversations.receive(item);
      backlog = [...waiting];
      conversations = new Conversations(root, readEvents, isRunning);
    });

    it("同じ tako が動いていれば、許可待ちのまま続ける", async () => {
      expect(await stateOf()).toBe("waiting");
      expect(readEvents).toHaveBeenCalledTimes(1);
    });

    it("止まっていた間のことを読む", async () => {
      backlog.push(
        event(4, { ...tool, event: "ended", result: "success" }),
        event(5, ended),
      );
      expect(await stateOf()).toBe("idle");
    });

    it("読み直しに失敗したら、次の機会に読み直す", async () => {
      readEvents.mockRejectedValueOnce(new Error("timeout"));
      expect(await stateOf()).toBe("idle");
      expect(await stateOf()).toBe("waiting");
    });

    it("覚えていた tako が動いていなければ、呼ばずに中断にする", async () => {
      isRunning.mockResolvedValueOnce(false);
      expect(await stateOf()).toBe("idle");
      expect(readEvents).not.toHaveBeenCalled();
    });

    it("受け取ったイベントを読み直しで先に読んでも、知らせる", async () => {
      const last = event(4, ended);
      backlog.push(last);
      const listener = vi.fn();
      conversations.watch(listener);
      await conversations.receive(last);
      expect(listener).toHaveBeenCalled();
      expect(await stateOf()).toBe("idle");
    });

    it("tako も止まっていたら、中断にする", async () => {
      readEvents.mockResolvedValueOnce({ events: [], missed: true });
      expect(await stateOf()).toBe("idle");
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

  it("会話を始めたことのあるフォルダーだけを返す", async () => {
    const folderOf = async (key: string) =>
      (await conversations.view(key)).folder;
    expect(await folderOf(KEY)).toBeNull();
    await conversations.link(KEY, "s1");
    expect(await folderOf(KEY)).toBe("/work");
    expect(await folderOf("/work/other.md")).toBe("/work");
    expect(await folderOf("/elsewhere/a.md")).toBeNull();
  });

  it("文書の会話でないセッションのことは出さない", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, started, { sessionId: "s2" }));
    expect(await stateOf()).toBe("idle");
    expect(await conversations.view("/elsewhere/a.md")).toEqual({
      session: null,
      state: "idle",
      folder: null,
    });
  });

  it("別のセッションで始め直したら、前の様子を消す", async () => {
    await conversations.link(KEY, "s1");
    await conversations.receive(event(1, asks));
    await conversations.link(KEY, "s2");
    expect(await stateOf()).toBe("idle");
    await conversations.receive(event(1, started, { sessionId: "s2" }));
    expect(await stateOf()).toBe("working");
  });

  it("読み直せなくても、届いたイベントは受け取る", async () => {
    await conversations.link(KEY, "s1");
    readEvents.mockRejectedValueOnce(new Error("gone"));
    await conversations.receive(event(5, asks));
    expect(await stateOf()).toBe("waiting");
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
