import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReviewClient } from "./chat.js";
import { type Author, type Client, isUnread, type Thread } from "./comments.js";
import { VERSION } from "./package-info.js";

type Env = Record<string, string | undefined>;

function detectClient(env: Env): Client | undefined {
  if (env.CLAUDECODE) return "claude";
  if (env.CODEX_THREAD_ID || env.CODEX_SESSION_ID) return "codex";
  return undefined;
}

/** 会話の ID を、環境変数から読む。エージェントが自分で決めなくて済むようにする。 */
function detectSession(env: Env): string | undefined {
  const id =
    env.CLAUDE_CODE_SESSION_ID ?? env.CODEX_THREAD_ID ?? env.CODEX_SESSION_ID;
  return id?.slice(0, 8);
}

export function agentAuthor(
  env: Env = process.env,
  session = detectSession(env),
): Extract<Author, { kind: "agent" }> {
  const client = detectClient(env);
  return {
    kind: "agent",
    ...(session ? { session } : {}),
    ...(client ? { client } : {}),
  };
}

/** 名前の中の記号をシェルに読ませないよう、単一引用符で囲む。 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** このコマンドを、もう一度動かすときの書き方。 */
export function cliCommand(): string {
  const cli = fileURLToPath(new URL("cli.js", import.meta.url));
  return cli.split(path.sep).includes("node_modules")
    ? `npx -y @yuske-nakajima/tako-markdown@${VERSION}`
    : `node ${shellQuote(cli)}`;
}

export const REPLY_GUIDE =
  "Replies render as GitHub Flavored Markdown; raw HTML shows as plain text, and links work only with http, https, or mailto. To show an image, write ![alt](/absolute/path.png) with a local PNG, JPEG, WebP, or GIF file, or pass its path in attachments. Image URLs are not loaded.";

export const RELINK_GUIDE =
  "Threads follow their passage when the document changes, including light edits. When a passage can no longer be found, the thread is reported as unlinked: move it with relink_comment_threads, quoting a short passage from one paragraph that appears once in the document. If you deleted the text, do not relink; reply to say so. If a thread sits on the wrong text and has no right place, detach it.";

/** エージェントに渡すスレッド。文章と、画像の場所を含む。 */
export function describeThread(thread: Thread) {
  return {
    threadId: thread.id,
    path: thread.path,
    quote: thread.anchor?.exact ?? null,
    ...(thread.detached ? { detached: true } : {}),
    resolved: thread.resolved,
    needsReply:
      !thread.resolved && thread.comments.at(-1)?.author.kind === "user",
    unreadByUser: isUnread(thread),
    comments: thread.comments.map(
      ({ author, body, createdAt, attachments = [] }) => ({
        author: author.kind,
        ...(author.kind === "agent" && author.session
          ? { session: author.session }
          : {}),
        body,
        createdAt: new Date(createdAt).toISOString(),
        ...(attachments.length > 0
          ? {
              attachments: attachments.map(({ name, path: file }) => ({
                name,
                path: file,
              })),
            }
          : {}),
      }),
    ),
  };
}

export const describeUnlinked = (threads: Thread[]) =>
  threads.map(({ id, anchor }) => ({
    threadId: id,
    quote: anchor?.exact ?? "",
  }));

const THREAD_GUIDE =
  "Answer in the thread with reply_comment_thread (threadId ";
const CHAT_GUIDE =
  "Answer in this conversation; your answer also appears in the pane.";

/** 画面のコメントを、tako の会話に送る文。 */
export function commentMessage(thread: Thread): string {
  const latest = thread.comments.at(-1);
  return [
    `I commented on ${thread.path} in the Markdown pane.`,
    thread.anchor
      ? `Passage: ${JSON.stringify(thread.anchor.exact)}`
      : "The comment is on the whole document.",
    ...(thread.comments.length > 1
      ? [
          "This continues an earlier discussion. Read it with get_comment_thread.",
        ]
      : []),
    `Comment: ${latest?.body ?? ""}`,
    ...(latest?.attachments ?? []).map((image) => `Image: ${image.path}`),
    `${THREAD_GUIDE}${thread.id}), so the reply appears beside the passage. Do not repeat the reply in the conversation.`,
  ].join("\n");
}

/** 文書の会話の入力欄に書いた文を、tako の会話に送る文。 */
export function chatMessage(
  file: string,
  text: string,
  images: string[],
): string {
  return [
    `I am reading ${file} in the Markdown pane. ${CHAT_GUIDE}`,
    "",
    text,
    ...images.map((image) => `Image: ${image}`),
  ].join("\n");
}

/** commentMessage と chatMessage の文から、利用者が書いたものを取り出す。ほかの文はそのまま返す。 */
export function readMessage(message: string): {
  text: string;
  images: number;
  thread?: string;
} {
  const lines = message.split("\n");
  let written: string[];
  let thread: string | undefined;
  if (lines[0]?.endsWith(` in the Markdown pane. ${CHAT_GUIDE}`))
    written = lines.slice(2);
  else if (lines[0]?.endsWith(" in the Markdown pane.")) {
    const first = lines.findIndex((line) => line.startsWith("Comment: "));
    const guide = lines.at(-1) ?? "";
    thread = guide.startsWith(THREAD_GUIDE)
      ? /^[0-9a-f]+/.exec(guide.slice(THREAD_GUIDE.length))?.[0]
      : undefined;
    if (first < 0 || !thread) return { text: message, images: 0 };
    written = lines.slice(first, -1);
    written[0] = written[0]?.slice("Comment: ".length) ?? "";
  } else return { text: message, images: 0 };
  let images = 0;
  while (written.at(-1)?.startsWith("Image: ")) {
    written.pop();
    images += 1;
  }
  return { text: written.join("\n"), images, ...(thread ? { thread } : {}) };
}

/** 会話に貼ると、コメントを待つコマンドを動かし始める文。 */
export function reviewRequest(file: string, client: ReviewClient): string {
  const cli = cliCommand();
  const brief = client === "claude" ? " --brief" : "";
  return [
    `Please review ${file} with me. I will write comments on it in tako's Markdown pane.`,
    client === "claude"
      ? "Start this command with the Monitor tool and keep it running:"
      : "Run this command in the background and keep it running:",
    `${cli} review ${shellQuote(file)}${brief}`,
    client === "claude"
      ? "Each comment notifies you with its thread id, and you read the whole thread with get_comment_thread. If that tool is not available, leave out --brief. Monitor stops after 30 minutes; start it again, and unanswered comments are delivered again."
      : "If you cannot read output while a command is running, add --once and run it again after each reply.",
    "Each JSON line it prints is a comment I wrote. Read the document and any attached images, then answer in that thread with reply_comment_thread, or with:",
    `${cli} review reply <thread-id> '<reply>'`,
    "The command exits when I finish the review, or with a replaced event when another conversation starts waiting on this file.",
    RELINK_GUIDE,
    REPLY_GUIDE,
  ].join("\n");
}
