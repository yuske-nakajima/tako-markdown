import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Lexer, Marked, type Token, type Tokens } from "marked";
import { CommentError } from "./comment-store.js";
import {
  type Attachment,
  attachmentFile,
  COMMENT_LIMITS,
  type CommentView,
  deliveryOf,
  IMAGE_EXTENSIONS,
  type ImageType,
  isUnread,
  type Thread,
  type ThreadView,
  type Upload,
} from "./comments.js";
import { escapeHtml } from "./html.js";

/** 返事の本文から、同じ返事の画像を指す書き方。1 から数える。 */
const ATTACHMENT = /^attachment:(\d+)$/;
const SAFE_LINK = /^(?:https?:|mailto:)/i;

/** 子を持たない字句を、本文に出てくる順に並べる。 */
function leavesOf(body: string): Token[] {
  const leaves: Token[] = [];
  const visit = (tokens: Token[]) => {
    for (const token of tokens) {
      if (token.type === "list")
        for (const item of (token as Tokens.List).items) visit(item.tokens);
      else if (token.type === "table") {
        const { header, rows } = token as Tokens.Table;
        for (const cell of [...header, ...rows.flat()]) visit(cell.tokens);
      } else if (token.type !== "image" && "tokens" in token && token.tokens)
        visit(token.tokens);
      else leaves.push(token);
    }
  };
  visit(new Lexer({ gfm: true }).lex(body));
  return leaves;
}

/**
 * 画像と、本文の中での位置。
 * コードなどに同じ書き方があっても取り違えないよう、前にある字句を順に読み飛ばす。
 */
function imagesIn(body: string): Array<{ image: Tokens.Image; at: number }> {
  const images: Array<{ image: Tokens.Image; at: number }> = [];
  let cursor = 0;
  for (const token of leavesOf(body)) {
    if (token.type === "image") {
      const at = body.indexOf(token.raw, cursor);
      if (at < 0) continue;
      images.push({ image: token as Tokens.Image, at });
      cursor = at + token.raw.length;
      continue;
    }
    // 一覧や引用の中では、字句の raw から行頭の字下げや記号が除かれている
    for (const line of token.raw.split("\n")) {
      const text = line.trim();
      const at = text ? body.indexOf(text, cursor) : -1;
      if (at >= 0) cursor = at + text.length;
    }
  }
  return images;
}

/** 手元のファイルの場所。URL と、すでに付いている画像は null。 */
function localPath(href: string): string | null {
  if (/^file:/i.test(href)) return fileURLToPath(href);
  if (/^(?:[a-z][a-z0-9+.-]+:|\/\/)/i.test(href)) return null;
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

async function upload(file: string, cwd: string): Promise<Upload> {
  const name = path.basename(file);
  const extension = path.extname(file).toLowerCase().replace(".jpeg", ".jpg");
  const type = (Object.keys(IMAGE_EXTENSIONS) as ImageType[]).find(
    (item) => IMAGE_EXTENSIONS[item] === extension,
  );
  if (!type)
    throw new CommentError(
      `Only PNG, JPEG, WebP, and GIF images can be attached: ${name}`,
    );
  const resolved = path.resolve(cwd, file);
  const info = await stat(resolved).catch(() => null);
  if (!info?.isFile()) throw new CommentError(`Image not found: ${name}`);
  if (info.size > COMMENT_LIMITS.imageBytes)
    throw new CommentError(
      `Images can be at most ${COMMENT_LIMITS.imageBytes / 1024 / 1024} MB: ${name}`,
    );
  // 元の場所は残さず、名前だけを渡す
  return { name, type, data: (await readFile(resolved)).toString("base64") };
}

/**
 * 返事の本文にある手元の画像と、別に渡された画像を、付ける画像にする。
 * 本文の画像は `attachment:N` に書き換え、その場所に出す。
 */
export async function collectImages(
  body: string,
  files: string[] = [],
  cwd = process.cwd(),
): Promise<{ body: string; uploads: Upload[] }> {
  const uploads: Upload[] = [];
  let rewritten = "";
  let end = 0;
  for (const { image, at } of imagesIn(body)) {
    const file = localPath(image.href);
    if (file === null) continue;
    uploads.push(await upload(file, cwd));
    rewritten += `${body.slice(end, at)}![${image.text}](attachment:${uploads.length})`;
    end = at + image.raw.length;
  }
  for (const file of files) uploads.push(await upload(file, cwd));
  return { body: rewritten + body.slice(end), uploads };
}

/**
 * エージェントの返事を HTML にする。ペインの中にそのまま入れるので、
 * 書かれた HTML は文字として出し、リンクの種類を絞り、画像は付いているものだけを出す。
 */
export function renderReply(
  body: string,
  attachments: Attachment[],
): { html: string; inline: Set<Attachment> } {
  const inline = new Set<Attachment>();
  const marked = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      code: ({ text }) => `<pre><code>${escapeHtml(text)}</code></pre>`,
      html: ({ raw }) => escapeHtml(raw),
      // marked は、<pre> などのあとの文を HTML の中とみなし、文字にせずに出す
      text: (token) =>
        "escaped" in token && token.escaped ? escapeHtml(token.raw) : false,
      image({ href, text }) {
        const index = Number(ATTACHMENT.exec(href)?.[1]) - 1;
        const attachment = attachments[index];
        if (!attachment) return escapeHtml(text);
        inline.add(attachment);
        return `<img src="/comment-images/${attachmentFile(attachment)}" alt="${escapeHtml(text || attachment.name)}">`;
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        return SAFE_LINK.test(href)
          ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`
          : text;
      },
    },
  });
  return { html: marked.parse(body, { async: false }), inline };
}

export function viewThread(thread: Thread): ThreadView {
  return {
    id: thread.id,
    anchor: thread.anchor,
    detached: thread.detached ?? false,
    resolved: thread.resolved,
    delivery: deliveryOf(thread),
    unread: isUnread(thread),
    comments: thread.comments.map(
      ({ id, author, body, createdAt, attachments = [] }): CommentView => {
        const rendered =
          author.kind === "agent" ? renderReply(body, attachments) : null;
        return {
          id,
          author: author.kind,
          client: author.kind === "agent" ? (author.client ?? null) : null,
          createdAt,
          text: body,
          html: rendered?.html ?? null,
          images: attachments
            .filter((attachment) => !rendered?.inline.has(attachment))
            .map((attachment) => ({
              name: attachment.name,
              file: attachmentFile(attachment),
            })),
        };
      },
    ),
  };
}
