/** ツールの状態。stopped は、終わりを確かめられないまま止まったもの。 */
export type ToolState =
  "running" | "waiting" | "success" | "error" | "denied" | "stopped";

/** 文書の会話で起きたこと。 */
export type ChatEntry =
  | {
      kind: "user";
      at: number;
      text: string;
      images: number;
      /** 文章へのコメントなら、そのスレッド。 */
      thread?: string;
    }
  | { kind: "assistant"; at: number; text: string }
  | {
      kind: "tool";
      at: number;
      id: string;
      name: string;
      /** 読んだファイルや動かしたコマンドなど、引数のうち見せるもの。 */
      detail: string;
      state: ToolState;
    };

/** 画面に渡すもの。Claude の文だけを HTML に描く。 */
export type ChatEntryView =
  | Exclude<ChatEntry, { kind: "assistant" }>
  | { kind: "assistant"; at: number; html: string };

export interface ChatView {
  /** まだ会話がなければ null。 */
  session: string | null;
  /** waiting は、利用者の許可を待っている。 */
  state: "idle" | "working" | "waiting";
  entries: ChatEntryView[];
}

/** 文書の会話に送るときに、tako に渡すもの。 */
export interface DocumentConversation {
  key: string;
  cwd: string;
  title: string;
}

/** 会話に送る文と、送り先の文書の会話。 */
export interface OutgoingMessage {
  message: string;
  conversation: DocumentConversation;
  /** 会話を始めたことのないフォルダーで、会話を始めることになるか。 */
  isNewFolder: boolean;
}

/** レビューを頼む相手。 */
export type ReviewClient = "claude" | "codex";
