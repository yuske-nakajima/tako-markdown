import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ThemeName, themeCss } from "@yuske-nakajima/tako-plugin-kit";
import { chatMessage, commentMessage, reviewRequest } from "./agent.js";
import { isAnchor } from "./anchor.js";
import { CommentError, type CommentStore } from "./comment-store.js";
import {
  COMMENT_LIMITS,
  type CommentedFile,
  type CommentsView,
  deliveryOf,
  isUnread,
  type Thread,
  type Upload,
} from "./comments.js";
import {
  type Conversations,
  conversationOf,
  isSessionId,
} from "./conversations.js";
import { documentKey } from "./document-text.js";
import { DocumentError, type Documents, documentKind } from "./documents.js";
import { declaredEncoding } from "./encoding.js";
import { escapeHtml } from "./html.js";
import type { LayoutFile } from "./layout.js";
import { plainText, renderMarkdown } from "./markdown.js";
import type { OpenedDocument } from "./messages.js";
import type { OpenedFiles } from "./opened-files.js";
import { type Place, parseTarget } from "./place.js";
import { viewThread } from "./reply.js";
import { revisionOf, writeTask } from "./tasks.js";
import { WorkspaceActions } from "./workspace-actions.js";
import { WorkspaceError, type WorkspaceStore } from "./workspace-store.js";
import { SEARCH_LIMITS } from "./workspaces.js";

/** tako の画面だけに、枠に入れることを許す。 */
const FRAME_ANCESTORS = "frame-ancestors http://127.0.0.1:* http://localhost:*";
/**
 * 文書は信頼できないので、直接開かれてもオリジンを持たせない。
 * allow-same-origin を足すと、文書のスクリプトがこのサーバーの操作を呼べるようになる。
 */
const SANDBOX = "sandbox allow-scripts allow-forms";
const MAX_BODY_BYTES = 64 * 1024;
/** 画像を付けたコメントの要求。画像は base64 にすると 4/3 の大きさになる。 */
const MAX_COMMENT_BYTES =
  Math.ceil((COMMENT_LIMITS.images * COMMENT_LIMITS.imageBytes * 4) / 3) +
  MAX_BODY_BYTES;

/** 書き出した一覧を読み込む要求。 */
const MAX_LIST_BYTES = 4 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** オリジンを持たない文書が、許しがないと使えない種類。モジュール、crossorigin のスタイル、フォント。 */
const SHARED_TYPE = /^(?:text\/javascript|text\/css|font\/)/;

/** DOCTYPE の直後の位置。なければ、BOM の直後の位置。 */
function afterDoctype(html: string): number {
  // UTF-8 の BOM は、latin1 として読むと 3 文字になる
  const start = /^(?:\uFEFF|\u00EF\u00BB\u00BF)?/.exec(html)?.[0].length ?? 0;
  let at = start;
  for (;;) {
    while (/\s/.test(html.charAt(at))) at += 1;
    if (!html.startsWith("<!--", at)) break;
    const end = html.indexOf("-->", at + 4);
    if (end < 0) return start;
    at = end + 3;
  }
  const doctype = /<!doctype[^>]*>/iy;
  doctype.lastIndex = at;
  return doctype.test(html) ? doctype.lastIndex : start;
}

/**
 * HTML にタグを足す。文字コードは変えない。
 * 文書が meta で自分のスクリプトを禁じていても動くよう、その meta より前に置く。
 */
function insertTag(html: Buffer, tag: string): Buffer {
  const insert = (text: string) => {
    const at = afterDoctype(text);
    return text.slice(0, at) + tag + text.slice(at);
  };
  const mark = html.subarray(0, 2).toString("hex");
  if (mark === "fffe")
    return Buffer.from(insert(html.toString("utf16le")), "utf16le");
  if (mark === "feff") {
    const swapped = Buffer.from(html.subarray(0, html.length & ~1)).swap16();
    return Buffer.from(insert(swapped.toString("utf16le")), "utf16le").swap16();
  }
  return Buffer.from(insert(html.toString("latin1")), "latin1");
}

/** 文書の枠の中で動かすスクリプト。文書を読み終えてから動く。 */
const documentScript = (origin: string) =>
  `<script defer src="${origin}/assets/document.js"></script>`;

/** 動画の途中からの再生に要る、1 つの範囲の要求を読む。範囲の指定でなければ null。 */
function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "invalid" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return null;
  const [first, last] = [match[1] ?? "", match[2] ?? ""];
  const start = first === "" ? Math.max(0, size - Number(last)) : Number(first);
  const end =
    first === "" || last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return start > end ? "invalid" : { start, end };
}

/** ビルドした画面と、文書の枠の中で使うファイル。 */
export interface WebFiles {
  pane: string;
  /** /assets/ の下で返すファイル。名前から中身を引く。 */
  assets: Map<string, Buffer>;
}

/** 画面にビルドで埋め込んだスクリプトだけを許す、CSP の値。 */
function scriptHashes(html: string): string {
  const hashes = [
    ...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi),
  ].map(
    ([, script = ""]) =>
      `'sha256-${createHash("sha256").update(script).digest("base64")}'`,
  );
  return hashes.join(" ") || "'none'";
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** DNS rebinding で別のサイトから読まれないよう、Host を確かめる。 */
function isLocalHost(host: string | undefined): host is string {
  return (
    host !== undefined && /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)
  );
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response
    .writeHead(status, { "content-type": "application/json; charset=utf-8" })
    .end(JSON.stringify(body));
}

async function readBody(
  request: IncomingMessage,
  limit: number,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit)
      throw new RequestError(413, "invalid", "要求が大きすぎます");
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value === "object" && value !== null)
      return value as Record<string, unknown>;
  } catch {
    // 下の誤りで答える
  }
  throw new RequestError(400, "invalid", "要求を JSON として読めません");
}

function readUploads(value: unknown): Upload[] {
  if (value === undefined) return [];
  if (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item?.name === "string" &&
        typeof item.type === "string" &&
        typeof item.data === "string",
    )
  )
    return value as Upload[];
  throw new RequestError(400, "invalid", "画像を読めません");
}

/** 引用は、描いたあとの文と元の文のどちらで渡されても見つかるよう、両方を候補にする。 */
function candidates(text: string, kind: OpenedDocument["kind"]): string[] {
  return kind === "markdown" ? [...new Set([text, plainText(text)])] : [text];
}

function markdownPage(
  source: string,
  name: string,
  theme: ThemeName | null,
  origin: string,
): string {
  const { html, hasDiagram, hasTasks } = renderMarkdown(source);
  const lines = source.split(/\r\n|\r|\n/).length;
  return `<!doctype html>
<html${theme ? ` data-tako-theme="${theme}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(name)}</title>
<style>${themeCss()}</style>
<link rel="stylesheet" href="${origin}/assets/document.css">
</head>
<body>
<article class="markdown" data-lines="${lines}"${hasTasks ? ` data-revision="${revisionOf(source)}"` : ""}>
${html}</article>
${hasDiagram ? `<script defer src="${origin}/assets/diagram.js"></script>\n` : ""}${documentScript(origin)}
</body>
</html>
`;
}

export interface HandlerParts {
  documents: Documents;
  web: WebFiles;
  layout: LayoutFile;
  comments: CommentStore;
  conversations: Conversations;
  workspaces: WorkspaceStore;
  opened: OpenedFiles;
}

export function createHandler({
  documents,
  web,
  layout,
  comments,
  conversations,
  workspaces,
  opened,
}: HandlerParts): (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void> {
  const lists = new WorkspaceActions(workspaces);
  const paneScripts = scriptHashes(web.pane);

  const openFile = async (file: string): Promise<OpenedDocument> => {
    const document = await documents.open(file);
    // 覚えられなくても、文書は出す
    void opened.add(document.path).catch(console.error);
    void workspaces.refreshTitle(document.path).catch(console.error);
    return document;
  };

  const openPlace = async (file: string, place: Place) => ({
    document: await openFile(file),
    place,
  });

  /** 開いた文書か、どれかの一覧にあるファイルか。 */
  const isKnown = async (file: string) => {
    if (documents.list().some((document) => document.path === file))
      return true;
    // 記録を読めなくても、一覧にあるファイルは開ける
    if (await opened.has(file).catch(() => false)) return true;
    const data = await workspaces.read();
    return data.workspaces.some(({ entries }) =>
      entries.some((entry) => entry.path === file),
    );
  };

  const openTarget = async (value: unknown, known: boolean) => {
    if (typeof value !== "string")
      throw new RequestError(400, "invalid", "target を指定してください");
    let target: ReturnType<typeof parseTarget>;
    try {
      target = parseTarget(value);
    } catch (error) {
      throw new RequestError(400, "invalid", (error as Error).message);
    }
    if (known && !(await isKnown(target.path)))
      throw new RequestError(403, "unlisted", target.path);
    const document = await openFile(target.path);
    const place: Place = {};
    if (target.line) place.line = target.line;
    if (target.heading)
      place.heading = candidates(
        target.heading.replace(/^\s*#{1,6}\s+/, ""),
        document.kind,
      );
    if (target.quote) place.quote = candidates(target.quote, document.kind);
    return { document, place };
  };

  /** 文書の中のリンクをたどる。文書のあるディレクトリーから見た場所として読む。 */
  const openLink = async (from: unknown, href: unknown) => {
    const source = typeof from === "string" ? documents.get(from) : null;
    if (!source || typeof href !== "string")
      throw new RequestError(400, "invalid", "リンクを読めません");
    try {
      const at = href.indexOf("#");
      const fragment = at < 0 ? "" : decodeURIComponent(href.slice(at + 1));
      const location = (at < 0 ? href : href.slice(0, at)).split("?")[0] ?? "";
      const file = /^file:/i.test(location)
        ? fileURLToPath(location)
        : path.resolve(path.dirname(source.path), decodeURIComponent(location));
      return await openPlace(file, fragment ? { fragment } : {});
    } catch (error) {
      if (error instanceof DocumentError) throw error;
      throw new RequestError(400, "invalid", "リンクを読めません");
    }
  };

  /** チェックの印を書き戻す。文書を変える操作はこれだけで、開いている Markdown に限る。 */
  const saveTask = async ({
    id,
    index,
    checked,
    revision,
  }: Record<string, unknown>) => {
    const document = typeof id === "string" ? documents.get(id) : null;
    if (
      document?.kind !== "markdown" ||
      !Number.isInteger(index) ||
      typeof checked !== "boolean" ||
      typeof revision !== "string"
    )
      throw new RequestError(400, "invalid", "チェックを変えられません");
    const saved = await writeTask(
      document.path,
      index as number,
      checked,
      revision,
    );
    if (saved === null)
      throw new RequestError(
        409,
        "changed",
        "表示したあとにファイルが変わりました",
      );
    return { revision: saved };
  };

  const requireDocument = (id: unknown): OpenedDocument => {
    const document = typeof id === "string" ? documents.get(id) : null;
    if (!document)
      throw new RequestError(404, "not-found", "文書が開かれていません");
    return document;
  };

  /** 開いている文書のコメントと、コメントのあるすべての文書を集める。 */
  const viewComments = async (id: string | null): Promise<CommentsView> => {
    const { threads, reviews } = await comments.read();
    const shown = id === null ? null : documents.get(id);
    const key = shown && (await documentKey(shown.path));
    const files = new Map<string, CommentedFile>();
    const fileOf = (file: string) => {
      const known = files.get(file);
      if (known) return known;
      const added = {
        path: file,
        name: path.basename(file),
        open: 0,
        resolved: 0,
        unread: 0,
        thinking: false,
        reviewing: false,
        missing: false,
      };
      files.set(file, added);
      return added;
    };
    for (const thread of threads) {
      const file = fileOf(thread.path);
      if (thread.resolved) file.resolved += 1;
      else file.open += 1;
      if (isUnread(thread)) file.unread += 1;
      if (deliveryOf(thread) === "thinking") file.thinking = true;
    }
    for (const review of reviews) fileOf(review.path).reviewing = true;
    await Promise.all(
      [...files.values()].map(async (file) => {
        const info = await stat(file.path).catch(() => null);
        file.missing = !info?.isFile();
      }),
    );
    const review = reviews.find((item) => item.path === key);
    return {
      path: key,
      threads: threads.filter((item) => item.path === key).map(viewThread),
      review: review ? { id: review.id, client: review.client ?? null } : null,
      files: [...files.values()],
    };
  };

  /** 会話に送る文。送れたら、画面が comment を添えて知らせる。 */
  const outgoing = async (thread: Thread) => ({
    thread: thread.id,
    reviewing: (await comments.read()).reviews.some(
      (review) => review.path === thread.path,
    ),
    comment: thread.comments.at(-1)?.id ?? "",
    message: commentMessage(thread),
    conversation: await conversationOf(thread.path),
  });

  /** 画面からのコメントの操作。@returns 知らない操作なら undefined */
  const changeComments = async (
    action: string,
    body: Record<string, unknown>,
  ): Promise<object | undefined> => {
    const threadId = () => {
      if (typeof body.thread === "string") return body.thread;
      throw new RequestError(400, "invalid", "スレッドを指定してください");
    };
    const text = () => {
      if (typeof body.text === "string") return body.text;
      throw new RequestError(400, "invalid", "本文を指定してください");
    };
    switch (action) {
      case "create": {
        const { anchor = null } = body;
        if (anchor !== null && !isAnchor(anchor))
          throw new RequestError(400, "invalid", "文章を読めません");
        const thread = await comments.create(
          requireDocument(body.document).path,
          anchor,
          { kind: "user" },
          text(),
          readUploads(body.images),
        );
        return outgoing(thread);
      }
      case "reply": {
        const thread = await comments.reply(
          threadId(),
          { kind: "user" },
          text(),
          readUploads(body.images),
        );
        return outgoing(thread);
      }
      case "message":
        return outgoing(await comments.get(threadId()));
      case "resolve":
        await comments.resolve(threadId(), body.resolved !== false);
        return {};
      case "resolve-file":
        if (typeof body.path !== "string")
          throw new RequestError(400, "invalid", "文書を指定してください");
        await comments.resolveAll(body.path);
        return {};
      case "see":
        await comments.see(threadId());
        return {};
      case "delivered": {
        if (typeof body.comment !== "string")
          throw new RequestError(400, "invalid", "コメントを指定してください");
        await comments.deliver(new Map([[threadId(), body.comment]]));
        return {};
      }
      case "finish":
        if (typeof body.review !== "string")
          throw new RequestError(400, "invalid", "レビューを指定してください");
        await comments.finishReview(body.review);
        return {};
      case "request":
        return {
          text: reviewRequest(
            requireDocument(body.document).path,
            body.client === "codex" ? "codex" : "claude",
          ),
        };
      default:
        return undefined;
    }
  };

  /** 文書の会話の操作。@returns 知らない操作なら undefined */
  const changeChat = async (
    action: string,
    body: Record<string, unknown>,
  ): Promise<object | undefined> => {
    if (action === "compose") {
      const key = await documentKey(requireDocument(body.document).path);
      const images = readUploads(body.images);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (text.length > COMMENT_LIMITS.body || (!text && images.length === 0))
        throw new RequestError(400, "invalid", "文を読めません");
      const saved = await comments.saveImages(images);
      return {
        message: chatMessage(
          key,
          text,
          saved.map((image) => image.path),
        ),
        conversation: await conversationOf(key),
      };
    }
    if (action === "link") {
      const { key, session } = body;
      if (
        typeof key !== "string" ||
        !path.isAbsolute(key) ||
        !isSessionId(session)
      )
        throw new RequestError(400, "invalid", "会話を読めません");
      await conversations.link(key, session);
      return {};
    }
    return undefined;
  };

  const sendFile = async (
    request: IncomingMessage,
    response: ServerResponse,
    file: string,
    theme: ThemeName | null,
    origin: string,
  ) => {
    const headers = {
      "cross-origin-resource-policy": "cross-origin",
      "content-security-policy": `${SANDBOX}; ${FRAME_ANCESTORS}`,
    };
    const kind = documentKind(file);
    if (kind === "markdown") {
      const source = await readFile(file, "utf8");
      response
        .writeHead(200, {
          ...headers,
          "content-type": "text/html; charset=utf-8",
          // 埋め込まれたスクリプトは動かさず、このプラグインのものだけを動かす
          "content-security-policy": [
            headers["content-security-policy"],
            "default-src 'none'",
            `script-src ${origin}/assets/`,
            "style-src 'unsafe-inline' http: https:",
            "img-src http: https: data:",
            "media-src http: https: data:",
            "font-src http: https: data:",
            "base-uri 'none'",
            "form-action 'none'",
          ].join("; "),
        })
        .end(markdownPage(source, path.basename(file), theme, origin));
      return;
    }
    if (kind === "html") {
      const source = await readFile(file);
      response
        .writeHead(200, {
          ...headers,
          // 文書が示していれば、ブラウザーの読み方に任せる
          "content-type":
            declaredEncoding(source) === null
              ? "text/html; charset=utf-8"
              : "text/html",
        })
        .end(insertTag(source, documentScript(origin)));
      return;
    }
    const type = CONTENT_TYPES[path.extname(file).toLowerCase()];
    const info = await stat(file).catch(() => null);
    if (!type || !info?.isFile())
      throw new RequestError(404, "not-found", "ファイルが見つかりません");
    const range = parseRange(request.headers.range, info.size);
    if (range === "invalid") {
      response
        .writeHead(416, { "content-range": `bytes */${info.size}` })
        .end();
      return;
    }
    const { start, end } = range ?? { start: 0, end: info.size - 1 };
    response.writeHead(range ? 206 : 200, {
      ...headers,
      "content-type": type,
      "accept-ranges": "bytes",
      "content-length": end - start + 1,
      ...(range
        ? { "content-range": `bytes ${start}-${end}/${info.size}` }
        : {}),
      ...(SHARED_TYPE.test(type)
        ? { "access-control-allow-origin": "null" }
        : {}),
    });
    if (info.size === 0) {
      response.end();
      return;
    }
    const stream = createReadStream(file, { start, end });
    stream.on("error", () => response.destroy());
    response.on("close", () => stream.destroy());
    stream.pipe(response);
  };

  const sendChanges = (response: ServerResponse) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(":\n\n");
    const stops = [
      documents.onChange((document) =>
        response.write(`data: ${JSON.stringify(document)}\n\n`),
      ),
      comments.watch(() => response.write("event: comments\ndata: {}\n\n")),
      workspaces.watch(() => response.write("event: workspaces\ndata: {}\n\n")),
      conversations.watch(() => response.write("event: chat\ndata: {}\n\n")),
    ];
    response.on("close", () => {
      for (const stop of stops) stop();
    });
  };

  const route = async (request: IncomingMessage, response: ServerResponse) => {
    const { host, origin: from } = request.headers;
    if (!isLocalHost(host))
      throw new RequestError(403, "forbidden", "Host が違います");
    const origin = `http://${host}`;
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("cache-control", "no-store");

    let url: URL;
    let segments: string[];
    try {
      url = new URL(request.url ?? "", origin);
      segments = url.pathname.slice(1).split("/").map(decodeURIComponent);
    } catch {
      throw new RequestError(400, "invalid", "URL を読めません");
    }
    const [root = "", id = ""] = segments;

    if (request.method === "POST") {
      // オリジンを持たない文書の枠と、ほかのサイトからの要求を断る
      if (from !== origin)
        throw new RequestError(403, "forbidden", "Origin が違います");
      const body = await readBody(
        request,
        root === "comments" || root === "chat"
          ? MAX_COMMENT_BYTES
          : root === "workspaces"
            ? MAX_LIST_BYTES
            : MAX_BODY_BYTES,
      );
      if (url.pathname === "/open")
        return sendJson(
          response,
          200,
          await openTarget(body.target, body.known === true),
        );
      if (url.pathname === "/open-link")
        return sendJson(response, 200, await openLink(body.from, body.href));
      if (url.pathname === "/layout") {
        await layout.save(body);
        return sendJson(response, 200, {});
      }
      if (url.pathname === "/task")
        return sendJson(response, 200, await saveTask(body));
      if (root === "workspaces" && segments.length === 2) {
        const result = await lists.run(id, body);
        if (result) return sendJson(response, 200, result);
      }
      if (root === "comments" && segments.length === 2) {
        const result = await changeComments(id, body);
        if (result) return sendJson(response, 200, result);
      }
      if (root === "chat" && segments.length === 2) {
        const result = await changeChat(id, body);
        if (result) return sendJson(response, 200, result);
      }
    } else if (request.method === "GET") {
      if (url.pathname === "/pane") {
        response
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            // 文書の枠が、ほかのサイトへ移らないようにする
            "content-security-policy": `frame-src ${origin}/doc/; script-src ${paneScripts}; ${FRAME_ANCESTORS}`,
          })
          .end(web.pane);
        return;
      }
      if (url.pathname === "/documents")
        return sendJson(response, 200, documents.list());
      if (url.pathname === "/layout")
        return sendJson(response, 200, await layout.read());
      if (url.pathname === "/workspaces")
        return sendJson(response, 200, await lists.view());
      if (url.pathname === "/workspaces/export") {
        const { name, list } = await lists.export(
          url.searchParams.get("workspace"),
          url.searchParams.get("sort") === "path",
        );
        response
          .writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.json`).replace(/['()*]/g, (mark) => `%${mark.charCodeAt(0).toString(16)}`)}`,
          })
          .end(`${JSON.stringify(list, null, 2)}\n`);
        return;
      }
      if (url.pathname === "/search")
        return sendJson(
          response,
          200,
          await lists.search(
            url.searchParams.get("workspace"),
            (url.searchParams.get("query") ?? "").slice(0, SEARCH_LIMITS.query),
          ),
        );
      if (url.pathname === "/comments")
        return sendJson(
          response,
          200,
          await viewComments(url.searchParams.get("document")),
        );
      if (url.pathname === "/chat")
        return sendJson(
          response,
          200,
          await conversations.view(
            await documentKey(
              requireDocument(url.searchParams.get("document")).path,
            ),
          ),
        );
      if (root === "comment-images" && segments.length === 2) {
        const image = await comments.image(id);
        if (image) {
          const content = await readFile(image.path);
          response.writeHead(200, { "content-type": image.type }).end(content);
          return;
        }
      }
      if (url.pathname === "/changes") return sendChanges(response);
      const asset = root === "assets" ? web.assets.get(id) : undefined;
      if (asset && segments.length === 2) {
        response
          .writeHead(200, {
            "content-type": CONTENT_TYPES[path.extname(id)] ?? "text/plain",
            "cross-origin-resource-policy": "cross-origin",
          })
          .end(asset);
        return;
      }
      if (root === "doc") {
        const file = await documents.resolveNeighbor(
          id,
          segments.slice(2).join("/"),
        );
        const theme = url.searchParams.get("theme");
        if (file)
          return sendFile(
            request,
            response,
            file,
            theme === "light" || theme === "dark" ? theme : null,
            origin,
          );
      }
    }
    throw new RequestError(404, "not-found", "見つかりません");
  };

  return async (request, response) => {
    try {
      await route(request, response);
    } catch (thrown) {
      const error =
        thrown instanceof CommentError
          ? new RequestError(422, "comment", thrown.message)
          : thrown instanceof WorkspaceError
            ? new RequestError(422, thrown.code, thrown.message)
            : thrown;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const known =
        error instanceof RequestError || error instanceof DocumentError;
      if (!known) console.error(error);
      const status =
        error instanceof RequestError ? error.status : known ? 422 : 500;
      const body = known
        ? { code: error.code, message: error.message }
        : { code: "failed", message: "文書を読めませんでした" };
      const { host } = request.headers;
      if (request.headers["sec-fetch-dest"] !== "iframe" || !isLocalHost(host))
        return sendJson(response, status, body);
      // 文書の枠には、理由をペインに知らせるだけのページを返す
      response
        .writeHead(status, {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": `${SANDBOX}; ${FRAME_ANCESTORS}`,
        })
        .end(
          `<!doctype html><html data-tako-error="${body.code}">${documentScript(`http://${host}`)}</html>`,
        );
    }
  };
}
