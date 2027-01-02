import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type {
  PluginEvent,
  PluginEventBacklog,
} from "@yuske-nakajima/tako-plugin-kit";
import type {
  ConversationView,
  DocumentConversation,
  OutgoingMessage,
} from "./chat.js";
import { readTitle } from "./document-text.js";
import { SharedFile } from "./shared-file.js";

/** 会話と結び付いていないセッションの、tako の場所を覚える数。 */
const MAX_ORIGINS = 500;

type Origin = Pick<PluginEvent, "takoUrl" | "takoInstanceId" | "sessionId">;

interface IndexData {
  version: 1;
  conversations: Array<{ path: string; session: string }>;
  /** 会話を始めたことのあるフォルダー。 */
  folders: string[];
}

/** 利用者の許可を待っているツール。 */
interface WaitingTool {
  kind: "tool";
  id: string;
  state: "waiting";
}

interface LogData {
  version: 1;
  /** 最後に受け取ったイベント。 */
  cursor: { instance: string; url: string; seq: number } | null;
  /** cursor の時点で、返事の途中か。 */
  isWorking: boolean;
  /** 版 1 の記録には、会話の文や、終わったツールも入っている。 */
  entries: Array<WaitingTool | { kind: string; state?: string }>;
}

const isWaiting = (entry: LogData["entries"][number]): entry is WaitingTool =>
  entry.kind === "tool" && entry.state === "waiting";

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

/** 会話を始める場所。文書のある git のリポジトリーの直下で、なければ文書のフォルダー。 */
async function folderOf(key: string): Promise<string> {
  const folder = path.dirname(key);
  for (let at = folder; ; at = path.dirname(at)) {
    // worktree とサブモジュールでは、.git はファイルになる
    if (await stat(path.join(at, ".git")).catch(() => null)) return at;
    if (path.dirname(at) === at) return folder;
  }
}

/** 会話を始める場所と名前。名前のために文書の全体を読む。 */
export async function conversationOf(
  key: string,
): Promise<DocumentConversation> {
  return { key, cwd: await folderOf(key), title: await readTitle(key) };
}

/** 文書ごとの会話のセッションを覚え、tako のイベントから、返事の途中か、許可を待っているかを知る。 */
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

  /** 版 1 の記録に残る会話の文を消す。文を見る画面はなく、次のイベントが届かない会話では残り続ける。 */
  async forgetMessages(): Promise<void> {
    const names = await readdir(this.#directory).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      },
    );
    for (const name of names) {
      const session = path.basename(name, ".json");
      if (!name.endsWith(".json") || !isSessionId(session)) continue;
      await this.#log(session)
        .update((data) => {
          data.entries = data.entries.filter(isWaiting);
        })
        .catch(console.error);
    }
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
      const cwd = await folderOf(key);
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

  /** tako から届いたイベントを受け取る。 */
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

  async view(key: string): Promise<ConversationView> {
    const cwd = await folderOf(key);
    const { folders } = await this.#index.read();
    const folder = folders.includes(cwd) ? cwd : null;
    const session = (await this.#load()).get(key) ?? null;
    if (session === null) return { session, state: "idle", folder };
    if (!this.#resumed.has(session))
      await this.#enqueue(() => this.#resume(session));
    const { entries } = await this.#log(session).read();
    return {
      session,
      state: !this.#working.has(session)
        ? "idle"
        : entries.some(isWaiting)
          ? "waiting"
          : "working",
      folder,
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
      let waiting = data.entries.filter(isWaiting);
      for (const event of events) {
        waiting = this.#apply(waiting, event);
        data.cursor = {
          instance: event.takoInstanceId,
          url: event.takoUrl,
          seq: event.seq,
        };
      }
      data.isWorking = this.#working.has(session);
      data.entries = waiting;
    });
  }

  /** @returns イベントのあとに、許可を待っているツール */
  #apply(waiting: WaitingTool[], event: PluginEvent): WaitingTool[] {
    const { sessionId } = event;
    if (event.kind === "session") {
      this.#working.delete(sessionId);
      return [];
    }
    if (event.kind === "turn") {
      if (event.event === "ended") {
        this.#working.delete(sessionId);
        return [];
      }
      this.#working.add(sessionId);
      return waiting;
    }
    if (event.kind !== "tool") return waiting;
    const others = waiting.filter(({ id }) => id !== event.toolUseId);
    if (event.event === "ended") return others;
    this.#working.add(sessionId);
    return event.event === "waiting"
      ? [...others, { kind: "tool", id: event.toolUseId, state: "waiting" }]
      : others;
  }
}
