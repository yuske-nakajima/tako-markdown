import type { Anchor } from "./anchor.js";

/** 会話の相手として見分けるもの。ほかのものは名前を残さない。 */
export type Client = "claude" | "codex";

export type Author =
  { kind: "user" } | { kind: "agent"; session?: string; client?: Client };

export const IMAGE_EXTENSIONS = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
} as const;
export type ImageType = keyof typeof IMAGE_EXTENSIONS;

export interface Attachment {
  id: string;
  name: string;
  type: ImageType;
  /** エージェントが読む、保存した場所。 */
  path: string;
}

export interface Upload {
  name: string;
  type: ImageType;
  /** base64 */
  data: string;
}

export interface Comment {
  id: string;
  author: Author;
  body: string;
  createdAt: number;
  attachments?: Attachment[];
}

export interface Thread {
  id: string;
  /** 文書の場所。シンボリックリンクをたどったあとのもの。 */
  path: string;
  /** コメントした文章。文書の全体へのコメントでは null。 */
  anchor: Anchor | null;
  /** 文章から外し、anchor は引用としてだけ残す。 */
  detached?: boolean;
  /**
   * ファイルの文字からは文章を探せないか。スクリプトが描く文字に付けたコメントでそうなる。
   * 画面では探せるので、エージェントには付け直しを求めない。
   */
  drawn?: boolean;
  resolved: boolean;
  createdAt: number;
  comments: Comment[];
  /** 最後の利用者のコメントを、エージェントに渡した時刻。 */
  deliveredAt?: number;
  /** 利用者がスレッドを最後に見た時刻。 */
  seenAt?: number;
}

/** コマンドが、文書へのコメントを待っていること。 */
export interface Review {
  id: string;
  path: string;
  session: string;
  client?: Client;
  /** 待っているコマンドのプロセス。止まっていれば、待っていないものとして扱う。 */
  pid: number;
}

export const COMMENT_LIMITS = {
  body: 10_000,
  images: 4,
  imageBytes: 5 * 1024 * 1024,
  links: 100,
} as const;

/** 返事のないまま、考えていると示し続ける時間。 */
const THINKING_MS = 10 * 60 * 1000;

/** 利用者の最後のコメントが、エージェントに届いているか。返事が済んでいれば null。 */
export type Delivery = "waiting" | "thinking" | "delivered" | null;

export function deliveryOf(thread: Thread, now = Date.now()): Delivery {
  if (thread.resolved || thread.comments.at(-1)?.author.kind !== "user")
    return null;
  if (thread.deliveredAt === undefined) return "waiting";
  return now - thread.deliveredAt < THINKING_MS ? "thinking" : "delivered";
}

/** 利用者がまだ見ていない返事があるか。 */
export function isUnread(thread: Thread): boolean {
  const last = thread.comments.at(-1);
  return (
    !thread.resolved &&
    last?.author.kind === "agent" &&
    last.createdAt > (thread.seenAt ?? 0)
  );
}

/** 画面に渡すコメント。body は、エージェントのものだけを HTML に描く。 */
export interface CommentView {
  id: string;
  author: Author["kind"];
  client: Client | null;
  createdAt: number;
  text: string;
  html: string | null;
  /** 本文の中に出していない画像。 */
  images: Array<{ name: string; file: string }>;
}

export interface ThreadView {
  id: string;
  anchor: Anchor | null;
  detached: boolean;
  resolved: boolean;
  delivery: Delivery;
  unread: boolean;
  comments: CommentView[];
}

/** コメントのある文書か、コマンドが待っている文書。 */
export interface CommentedFile {
  path: string;
  name: string;
  open: number;
  resolved: number;
  unread: number;
  thinking: boolean;
  reviewing: boolean;
  /** 消えたか移されて、開けないか。 */
  missing: boolean;
}

export interface CommentsView {
  /** 開いている文書の、CommentedFile と同じ形の場所。 */
  path: string | null;
  threads: ThreadView[];
  /** この文書のコメントを待っているコマンド。 */
  review: { id: string; client: Client | null } | null;
  files: CommentedFile[];
}

export const attachmentFile = ({ id, type }: Attachment) =>
  `${id}${IMAGE_EXTENSIONS[type]}`;
