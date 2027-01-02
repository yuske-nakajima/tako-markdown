/** 文書ごとの会話の様子。 */
export interface ConversationView {
  /** まだ会話がなければ null。 */
  session: string | null;
  /** waiting は、利用者の許可を待っている。 */
  state: "idle" | "working" | "waiting";
  /** 会話を始める場所。利用者がそこで会話を始めたことがなければ null。 */
  folder: string | null;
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
