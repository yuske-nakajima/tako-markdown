import { stat, unlink } from "node:fs/promises";
import path from "node:path";
import type {
  PluginEvent,
  PluginEventBacklog,
} from "@yuske-nakajima/tako-plugin-kit";
import { readMessage } from "./agent.js";
import type {
  ChatEntry,
  ChatView,
  DocumentConversation,
  OutgoingMessage,
} from "./chat.js";
import { readTitle } from "./document-text.js";
import { renderReply } from "./reply.js";
import { SharedFile } from "./shared-file.js";

/** 会話ごとに残す数。古いものから消す。 */
const MAX_ENTRIES = 200;
const MAX_TEXT = 20_000;
const MAX_DETAIL = 300;
/** 会話と結び付いていないセッションの、tako の場所を覚える数。 */
const MAX_ORIGINS = 500;

type Origin = Pick<PluginEvent, "takoUrl" | "takoInstanceId" | "sessionId">;

interface IndexData {
  version: 1;
  conversations: Array<{ path: string; session: string }>;
  /** 会話を始めたことのあるフォルダー。 */
  folders: string[];
}

interface LogData {
  version: 1;
  /** 最後に受け取ったイベント。 */
  cursor: { instance: string; url: string; seq: number } | null;
  /** cursor の時点で、返事の途中か。 */
  isWorking: boolean;
  entries: ChatEntry[];
}

function isIndexData(value: unknown): value is IndexData {
  const data = value as Partial<IndexData> | null;
  return (
    data?.version === 1 &&
    Array.isArray(data.conversations) &&
    data.conversations.every(
      (item) =>
        typeof item?.path === "string" &&
        typeof item.session === "string" &&
        isSessionId(item.session),
    ) &&
    Array.isArray(data.folders) &&
    data.folders.every((folder) => typeof folder === "string")
  );
}

function isLogData(value: unknown): value is LogData {
  const data = value as Partial<LogData> | null;
  return (
    data?.version === 1 &&
    (data.cursor === null ||
      (typeof data.cursor?.seq === "number" &&
        typeof data.cursor.url === "string")) &&
    typeof data.isWorking === "boolean" &&
    Array.isArray(data.entries) &&
    data.entries.every((entry) => typeof entry?.kind === "string")
  );
}

/** ファイルの名前にも使うので、使える文字を絞る。 */
export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]{1,100}$/.test(value);
}

/** 引数のうち、何をしているかがわかるものを 1 つ選ぶ。 */
function detailOf(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const given = input as Record<string, unknown>;
  for (const name of [
    "file_path",
    "notebook_path",
    "command",
    "pattern",
    "url",
    "query",
    "path",
    "description",
  ]) {
    const value = given[name];
    if (typeof value === "string" && value.trim())
      return value.trim().slice(0, MAX_DETAIL);
  }
  return "";
}

/** 会話を始める場所と名前。場所は、文書のある git のリポジトリーの直下で、なければ文書のフォルダー。 */
export async function conversationOf(
  key: string,
): Promise<DocumentConversation> {
  const folder = path.dirname(key);
  let cwd = folder;
  for (let at = folder; ; at = path.dirname(at)) {
    // worktree とサブモジュールでは、.git はファイルになる
    if (await stat(path.join(at, ".git")).catch(() => null)) {
      cwd = at;
      break;
    }
    if (path.dirname(at) === at) break;
  }
  return { key, cwd, title: await readTitle(key) };
}

/** 文書ごとの会話で起きたことを、tako のイベントから集めて残す。 */
export class Conversations {
  readonly #directory: string;
  readonly #readEvents: (
    origin: Origin,
    after: number,
  ) => Promise<PluginEventBacklog>;
  readonly #isRunning: (origin: Origin) => Promise<boolean>;
  readonly #index: SharedFile<IndexData>;
  readonly #logs = new Map<string, SharedFile<LogData>>();
  /** 文書の場所から、セッションを引く。 */
  #sessions: Promise<Map<string, string>> | null = null;
  readonly #origins = new Map<string, Origin>();
  /** 返事の途中のセッション。 */
  readonly #working = new Set<string>();
  /** このサーバーが止まっていた間のことを、読み直したセッション。 */
  readonly #resumed = new Set<string>();
  readonly #listeners = new Set<() => void>();
  #queue: Promise<unknown> = Promise.resolve();

  /** @param isRunning 覚えていた tako がいまも動いているか。readEvents はトークンを送るので、先に確かめる */
  constructor(
    directory: string,
    readEvents: (origin: Origin, after: number) => Promise<PluginEventBacklog>,
    isRunning: (origin: Origin) => Promise<boolean>,
  ) {
    this.#directory = path.join(directory, "conversations");
    this.#readEvents = readEvents;
    this.#isRunning = isRunning;
    this.#index = new SharedFile<IndexData>(
      path.join(directory, "conversations.json"),
      () => ({ version: 1, conversations: [], folders: [] }),
      isIndexData,
    );
  }

  watch(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** 文書の会話に送る文に、送り先を添える。 */
  async address(key: string, message: string): Promise<OutgoingMessage> {
    const conversation = await conversationOf(key);
    // コメントを保存したあとにも呼ばれる。覚えたフォルダーを読めなければ、確かめ直す
    const { folders } = await this.#index.read().catch((error) => {
      console.error(error);
      return { folders: [] as string[] };
    });
    return {
      message,
      conversation,
      isNewFolder: !folders.includes(conversation.cwd),
    };
  }

  /** 文書の会話のセッションを覚え、始まってから今までのイベントを読む。 */
  link(key: string, session: string): Promise<void> {
    return this.#enqueue(async () => {
      const sessions = await this.#load();
      const previous = sessions.get(key);
      const { cwd } = await conversationOf(key);
      const { folders } = await this.#index.read();
      if (previous === session && folders.includes(cwd)) return;
      await this.#index.update((data) => {
        data.conversations = [
          ...data.conversations.filter((item) => item.path !== key),
          { path: key, session },
        ];
        if (!data.folders.includes(cwd)) data.folders.push(cwd);
      });
      if (previous === session) return;
      sessions.set(key, session);
      if (previous && ![...sessions.values()].includes(previous)) {
        this.#logs.delete(previous);
        await unlink(this.#logFile(previous)).catch(() => {});
      }
      const origin = this.#origins.get(session);
      this.#origins.delete(session);
      // まだ何も届いていなければ、最初に届いたイベントが、それより前を読み直す
      if (origin) {
        const { events } = await this.#readEvents(origin, 0).catch((error) => {
          console.error(error);
          return { events: [] };
        });
        await this.#save(session, events);
      }
      this.#notify();
    });
  }

  /** tako から届いたイベントを受け取る。文書の会話でなければ、中身を残さない。 */
  receive(event: PluginEvent): Promise<void> {
    return this.#enqueue(async () => {
      const { sessionId, takoInstanceId, takoUrl, seq } = event;
      if (![...(await this.#load()).values()].includes(sessionId)) {
        this.#remember({ sessionId, takoInstanceId, takoUrl });
        return;
      }
      await this.#resume(sessionId);
      const { cursor, isWorking } = await this.#log(sessionId).read();
      const isSame = cursor?.instance === takoInstanceId;
      const last = isSame ? cursor.seq : 0;
      if (seq <= last) return;
      if (isSame && isWorking) this.#working.add(sessionId);
      let events = [event];
      if (seq > last + 1) {
        const backlog = await this.#readEvents(event, last).catch(() => null);
        if (backlog && backlog.events.length > 0) events = backlog.events;
      }
      await this.#save(sessionId, events);
      this.#notify();
    });
  }

  async view(key: string): Promise<ChatView> {
    const session = (await this.#load()).get(key) ?? null;
    if (session === null) return { session, state: "idle", entries: [] };
    if (!this.#resumed.has(session))
      await this.#enqueue(() => this.#resume(session));
    const { entries } = await this.#log(session).read();
    const isWorking = this.#working.has(session);
    const isWaiting = entries.some(
      (entry) => entry.kind === "tool" && entry.state === "waiting",
    );
    return {
      session,
      state: !isWorking ? "idle" : isWaiting ? "waiting" : "working",
      entries: entries.map((entry) => {
        if (entry.kind === "assistant")
          return {
            kind: entry.kind,
            at: entry.at,
            html: renderReply(entry.text, []).html,
          };
        return entry.kind === "tool" &&
          !isWorking &&
          (entry.state === "running" || entry.state === "waiting")
          ? { ...entry, state: "stopped" }
          : entry;
      }),
    };
  }

  /** 起動し直したあとに、同じ tako から続きを読む。通信に失敗したら、次の機会に読み直す。tako も起動し直していたら、返事は止まっている。 */
  async #resume(session: string): Promise<void> {
    if (this.#resumed.has(session)) return;
    const { cursor, isWorking } = await this.#log(session).read();
    const origin = cursor && {
      sessionId: session,
      takoInstanceId: cursor.instance,
      takoUrl: cursor.url,
    };
    if (!origin || !(await this.#isRunning(origin))) {
      this.#resumed.add(session);
      return;
    }
    const backlog = await this.#readEvents(origin, cursor.seq).catch(
      () => null,
    );
    if (!backlog) return;
    if (!backlog.missed || backlog.events.length > 0) {
      if (isWorking) this.#working.add(session);
      await this.#save(session, backlog.events);
    }
    // 保存の途中で、読み直しが済んだことにしない
    this.#resumed.add(session);
    if (backlog.events.length > 0) this.#notify();
  }

  /** 届いた順に 1 つずつ行う。 */
  #enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.#queue.then(work);
    this.#queue = next.catch(() => {});
    return next;
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }

  #load(): Promise<Map<string, string>> {
    this.#sessions ??= this.#index.read().then(
      ({ conversations }) =>
        new Map(conversations.map((item) => [item.path, item.session])),
      (error) => {
        this.#sessions = null;
        throw error;
      },
    );
    return this.#sessions;
  }

  #remember(origin: Origin): void {
    this.#origins.delete(origin.sessionId);
    this.#origins.set(origin.sessionId, origin);
    const [oldest] = this.#origins.keys();
    if (this.#origins.size > MAX_ORIGINS && oldest !== undefined)
      this.#origins.delete(oldest);
  }

  #logFile(session: string): string {
    return path.join(this.#directory, `${session}.json`);
  }

  #log(session: string): SharedFile<LogData> {
    let log = this.#logs.get(session);
    if (!log) {
      log = new SharedFile<LogData>(
        this.#logFile(session),
        () => ({ version: 1, cursor: null, isWorking: false, entries: [] }),
        isLogData,
      );
      this.#logs.set(session, log);
    }
    return log;
  }

  async #save(session: string, events: PluginEvent[]): Promise<void> {
    if (events.length === 0) return;
    await this.#log(session).update((data) => {
      for (const event of events) {
        this.#apply(data.entries, event);
        data.cursor = {
          instance: event.takoInstanceId,
          url: event.takoUrl,
          seq: event.seq,
        };
      }
      data.isWorking = this.#working.has(session);
      data.entries = data.entries.slice(-MAX_ENTRIES);
    });
  }

  #apply(entries: ChatEntry[], event: PluginEvent): void {
    const { sessionId, at } = event;
    if (event.kind === "session") {
      this.#working.delete(sessionId);
      for (const entry of entries)
        if (
          entry.kind === "tool" &&
          (entry.state === "running" || entry.state === "waiting")
        )
          entry.state = "stopped";
      return;
    }
    if (event.kind === "turn") {
      if (event.event === "ended") this.#working.delete(sessionId);
      else this.#working.add(sessionId);
      return;
    }
    if (event.kind === "message") {
      if (event.role === "assistant") {
        const text = event.text.slice(0, MAX_TEXT);
        if (text.trim()) entries.push({ kind: "assistant", at, text });
        return;
      }
      const message = readMessage(event.text);
      entries.push({
        kind: "user",
        at,
        ...message,
        text: message.text.slice(0, MAX_TEXT),
        images: message.images + event.images,
      });
      return;
    }
    if (event.kind === "tool" && event.event === "started") {
      this.#working.add(sessionId);
      entries.push({
        kind: "tool",
        at,
        id: event.toolUseId,
        name: event.name,
        detail: "",
        state: "running",
      });
      return;
    }
    const tool = entries.findLast(
      (entry) => entry.kind === "tool" && entry.id === event.toolUseId,
    );
    if (tool?.kind !== "tool") return;
    if (event.kind === "tool-input") tool.detail = detailOf(event.input);
    else if (event.event === "ended") tool.state = event.result;
    else {
      this.#working.add(sessionId);
      tool.state = "waiting";
    }
  }
}
