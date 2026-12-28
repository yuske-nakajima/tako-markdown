import { randomBytes } from "node:crypto";
import { mkdir, stat, unlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { type Anchor, isAnchor, locateAnchor } from "./anchor.js";
import {
  type Attachment,
  type Author,
  attachmentFile,
  type Client,
  COMMENT_LIMITS,
  type Comment,
  IMAGE_EXTENSIONS,
  type ImageType,
  type Review,
  type Thread,
  type Upload,
} from "./comments.js";
import {
  anchorForQuote,
  documentKey,
  readDocumentText,
} from "./document-text.js";
import { documentKind } from "./documents.js";
import { SharedFile } from "./shared-file.js";

interface CommentData {
  version: 1;
  threads: Thread[];
  reviews: Review[];
}

/** ほかの場所から持ってきたスレッド。画像は、写すときに保存し直す。 */
export type ImportedThread = Omit<Thread, "comments"> & {
  comments: Array<Omit<Comment, "attachments"> & { uploads: Upload[] }>;
};

/** 操作を断る理由。呼び出し元にそのまま見せる。 */
export class CommentError extends Error {}

/** 待っているコマンドが、動いていることを示す間隔。 */
const BEAT_MS = 5_000;
/** これより長く示されなければ、止まったとみなす。 */
const SILENT_MS = 30_000;

const SIGNATURES: Record<ImageType, (bytes: Buffer) => boolean> = {
  "image/png": (bytes) =>
    bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a",
  "image/jpeg": (bytes) => bytes.subarray(0, 3).toString("hex") === "ffd8ff",
  "image/webp": (bytes) =>
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP",
  "image/gif": (bytes) =>
    /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("latin1")),
};

/** コマンドの引数で、オプションと読み違えない文字だけにする。 */
const newId = () => randomBytes(8).toString("hex");

export function isThread(value: unknown): value is Thread {
  const thread = value as Partial<Thread> | null;
  return (
    typeof thread === "object" &&
    thread !== null &&
    typeof thread.id === "string" &&
    typeof thread.path === "string" &&
    typeof thread.resolved === "boolean" &&
    typeof thread.createdAt === "number" &&
    (thread.anchor === null ||
      (typeof thread.anchor?.exact === "string" &&
        typeof thread.anchor.prefix === "string" &&
        typeof thread.anchor.suffix === "string")) &&
    Array.isArray(thread.comments) &&
    thread.comments.length > 0 &&
    thread.comments.every(
      (comment) =>
        typeof comment?.id === "string" &&
        typeof comment.body === "string" &&
        typeof comment.createdAt === "number" &&
        (comment.author?.kind === "user" || comment.author?.kind === "agent"),
    )
  );
}

function isCommentData(value: unknown): value is CommentData {
  const data = value as Partial<CommentData> | null;
  return (
    data?.version === 1 &&
    Array.isArray(data.threads) &&
    data.threads.every(isThread) &&
    Array.isArray(data.reviews)
  );
}

/** プロセスが動いているか。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ほかの利用者のプロセスには合図を送れない
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** 付けられる種類と大きさの画像か。 */
export function isImage(type: string, bytes: Buffer): type is ImageType {
  return (
    bytes.length <= COMMENT_LIMITS.imageBytes &&
    Object.hasOwn(IMAGE_EXTENSIONS, type) &&
    SIGNATURES[type as ImageType](bytes)
  );
}

/** @throws 名前の打ち間違いのように、ファイルがないとき */
export async function requireFile(file: string): Promise<void> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new CommentError(`File not found: ${file}`);
}

function checkBody(body: string, uploads: Upload[]): void {
  if (!body.trim() && uploads.length === 0)
    throw new CommentError("The comment is empty.");
  if (body.length > COMMENT_LIMITS.body)
    throw new CommentError(
      `A comment can have at most ${COMMENT_LIMITS.body} characters.`,
    );
}

/** ファイルから文章を探せなくなった、未解決のスレッド。ファイルを読めないときは空にする。 */
export async function findUnlinked(threads: Thread[]): Promise<Thread[]> {
  const texts = new Map<string, string | null>();
  const unlinked: Thread[] = [];
  for (const thread of threads) {
    if (!thread.anchor || thread.resolved || thread.detached || thread.drawn)
      continue;
    let text = texts.get(thread.path);
    if (text === undefined) {
      text = await readDocumentText(thread.path).catch(() => null);
      texts.set(thread.path, text);
    }
    if (text !== null && !locateAnchor(text, thread.anchor))
      unlinked.push(thread);
  }
  return unlinked;
}

/** コメントを、サーバー、MCP、コマンドの別々のプロセスから読み書きする。 */
export class CommentStore {
  readonly #shared: SharedFile<CommentData>;
  readonly #images: string;
  /** 待っているコマンドごとに 1 つのファイルを置き、更新の時刻で動いていることを示す。 */
  readonly #beats: string;
  readonly #beating = new Map<string, NodeJS.Timeout>();

  constructor(directory: string) {
    this.#shared = new SharedFile<CommentData>(
      path.join(directory, "comments.json"),
      () => ({ version: 1, threads: [], reviews: [] }),
      isCommentData,
    );
    this.#images = path.join(directory, "comment-images");
    this.#beats = path.join(directory, "reviews");
  }

  watch(listener: () => void): () => void {
    return this.#shared.watch(listener);
  }

  /** @returns すべてのスレッドと、今も待っているコマンド */
  async read(): Promise<{ threads: Thread[]; reviews: Review[] }> {
    const { threads, reviews } = await this.#shared.read();
    return { threads, reviews: await this.#waiting(reviews) };
  }

  async list(file: string): Promise<Thread[]> {
    const key = await documentKey(file);
    return (await this.#shared.read()).threads.filter(
      (thread) => thread.path === key,
    );
  }

  async get(id: string): Promise<Thread> {
    return find(await this.#shared.read(), id);
  }

  /** @param at 文章か、文章の引用。文書の全体へのコメントなら null */
  async create(
    file: string,
    at: Anchor | { quote: string } | null,
    author: Author,
    body: string,
    uploads: Upload[] = [],
  ): Promise<Thread> {
    checkBody(body, uploads);
    await requireFile(file);
    const key = await documentKey(file);
    let anchor: Anchor | null = null;
    let drawn = false;
    if (at && "quote" in at) anchor = await this.#anchorFor(key, at.quote);
    else if (at) {
      if (!isAnchor(at)) throw new CommentError("The passage is not valid.");
      anchor = { exact: at.exact, prefix: at.prefix, suffix: at.suffix };
      const text = await readDocumentText(key).catch(() => null);
      drawn = text !== null && !locateAnchor(text, anchor);
    }
    return this.#withImages(uploads, (attachments) =>
      this.#shared.update((data) => {
        const comment = newComment(author, body, attachments);
        const thread: Thread = {
          id: newId(),
          path: key,
          anchor,
          ...(drawn ? { drawn } : {}),
          resolved: false,
          createdAt: comment.createdAt,
          comments: [comment],
        };
        data.threads.push(thread);
        return structuredClone(thread);
      }),
    );
  }

  /** @param quote 渡すと、スレッドをこの文章に付け直す */
  async reply(
    id: string,
    author: Author,
    body: string,
    uploads: Upload[] = [],
    quote?: string,
  ): Promise<Thread> {
    checkBody(body, uploads);
    const current = await this.get(id);
    const anchor =
      quote === undefined
        ? undefined
        : await this.#anchorFor(current.path, quote);
    return this.#withImages(uploads, (attachments) =>
      this.#change(id, (thread) => {
        if (anchor) attach(thread, anchor);
        thread.comments.push(newComment(author, body, attachments));
        delete thread.deliveredAt;
        // 片付けたあとに話を続けたら、また見えるところに出す
        thread.resolved = false;
      }),
    );
  }

  async relink(id: string, quote: string): Promise<Thread> {
    const { path: file } = await this.get(id);
    const anchor = await this.#anchorFor(file, quote);
    return this.#change(id, (thread) => attach(thread, anchor));
  }

  detach(id: string): Promise<Thread> {
    return this.#change(id, (thread) => {
      if (!thread.anchor)
        throw new CommentError(
          "The thread is on the whole document, so there is no passage to detach from.",
        );
      thread.detached = true;
    });
  }

  resolve(id: string, resolved: boolean): Promise<Thread> {
    return this.#change(id, (thread) => {
      thread.resolved = resolved;
    });
  }

  /** 文書のすべてのスレッドを解決済みにする。 */
  resolveAll(key: string): Promise<void> {
    return this.#shared.update((data) => {
      for (const thread of data.threads)
        if (thread.path === key) thread.resolved = true;
    });
  }

  see(id: string): Promise<Thread> {
    return this.#change(id, (thread) => {
      const last = thread.comments.at(-1)?.createdAt ?? 0;
      thread.seenAt = Math.max(thread.seenAt ?? 0, last);
    });
  }

  /**
   * 利用者のコメントを、エージェントに渡したことを残す。
   * @param comments スレッドの id と、渡した時点の最後のコメントの id
   */
  deliver(comments: Map<string, string>): Promise<void> {
    return this.#shared.update((data) => {
      for (const thread of data.threads)
        if (comments.get(thread.id) === thread.comments.at(-1)?.id)
          thread.deliveredAt = Date.now();
    });
  }

  /** 文書のコメントを待ち始める。1 つの文書を待つコマンドは、最後に始めたものだけにする。 */
  async startReview(
    file: string,
    session: string,
    client: Client | undefined,
  ): Promise<Review> {
    const review: Review = {
      id: newId(),
      path: await documentKey(file),
      session,
      ...(client ? { client } : {}),
      pid: process.pid,
    };
    const beat = path.join(this.#beats, review.id);
    await mkdir(this.#beats, { recursive: true, mode: 0o700 });
    await writeFile(beat, "", { mode: 0o600 });
    const timer = setInterval(() => {
      const now = new Date();
      // ほかのプロセスが終わらせると、ファイルはなくなっている
      utimes(beat, now, now).catch(() => {});
    }, BEAT_MS);
    timer.unref();
    this.#beating.set(review.id, timer);
    let removed: Review[] = [];
    await this.#shared.update((data) => {
      const kept = data.reviews.filter(
        (item) => item.path !== review.path && isAlive(item.pid),
      );
      // 同じ文書を待つコマンドの印は残し、置き換えられたと知らせる
      removed = data.reviews.filter(({ pid }) => !isAlive(pid));
      data.reviews = [...kept, review];
    });
    await Promise.all(removed.map(({ id }) => this.#removeBeat(id)));
    return review;
  }

  /** プロセスの番号は使い回されるので、動いていることを示し続けているかも確かめる。 */
  async #waiting(reviews: Review[]): Promise<Review[]> {
    const states = await Promise.all(
      reviews.map(async ({ id, pid }) => {
        // 自分の分は、スリープから戻った直後のように時刻が古くても待っている
        if (this.#beating.has(id)) return true;
        if (!isAlive(pid)) return false;
        const beat = await stat(
          path.join(this.#beats, path.basename(id)),
        ).catch(() => null);
        return beat !== null && Date.now() - beat.mtimeMs < SILENT_MS;
      }),
    );
    return reviews.filter((_review, index) => states[index]);
  }

  #removeBeat(id: string): Promise<void> {
    return unlink(path.join(this.#beats, path.basename(id))).catch(() => {});
  }

  /** 待っているコマンドを終わらせる。コマンドは、自分の記録が消えたことで終わりを知る。 */
  async finishReview(id: string): Promise<void> {
    clearInterval(this.#beating.get(id));
    this.#beating.delete(id);
    // 記録より先に印を消し、置き換えられたのと見分けられるようにする
    await this.#removeBeat(id);
    await this.#shared.update((data) => {
      data.reviews = data.reviews.filter((item) => item.id !== id);
    });
  }

  /** 記録の消えた待ち受けが、同じ文書を待つほかのコマンドに置き換えられたのか。 */
  async wasReplaced(id: string): Promise<boolean> {
    return (await stat(path.join(this.#beats, id)).catch(() => null)) !== null;
  }

  /** @returns 保存した画像の場所。コメントに付いていないものは null */
  async image(name: string): Promise<Attachment | null> {
    for (const { comments } of (await this.#shared.read()).threads)
      for (const { attachments = [] } of comments)
        for (const attachment of attachments)
          if (attachmentFile(attachment) === name) return attachment;
    return null;
  }

  /** ほかの場所から持ってきたスレッドを足す。すでにあるものは飛ばす。 */
  async import(imported: ImportedThread[]): Promise<number> {
    if (imported.length === 0) return 0;
    const saved: Attachment[] = [];
    try {
      const threads: Thread[] = [];
      for (const { comments, ...thread } of imported) {
        const kept: Comment[] = [];
        for (const { uploads, ...comment } of comments) {
          const attachments = await this.saveImages(uploads);
          saved.push(...attachments);
          kept.push({
            ...comment,
            ...(attachments.length > 0 ? { attachments } : {}),
          });
        }
        threads.push({ ...thread, comments: kept });
      }
      return await this.#shared.update((data) => {
        const known = new Set(data.threads.map(({ id }) => id));
        const added = threads.filter(({ id }) => !known.has(id));
        data.threads.push(...added);
        return added.length;
      });
    } catch (error) {
      await removeImages(saved);
      throw error;
    }
  }

  /** 画像を確かめて保存する。 */
  async saveImages(uploads: Upload[]): Promise<Attachment[]> {
    if (uploads.length > COMMENT_LIMITS.images)
      throw new CommentError(
        `Attach at most ${COMMENT_LIMITS.images} images to a comment.`,
      );
    const decoded = uploads.map(({ name, type, data }) => {
      const bytes = Buffer.from(data, "base64");
      if (bytes.length > COMMENT_LIMITS.imageBytes)
        throw new CommentError(
          `Images can be at most ${COMMENT_LIMITS.imageBytes / 1024 / 1024} MB: ${name}`,
        );
      if (!isImage(type, bytes))
        throw new CommentError(
          `Only PNG, JPEG, WebP, and GIF images can be attached: ${name}`,
        );
      return { name: path.basename(name), type, bytes };
    });
    if (decoded.length === 0) return [];
    await mkdir(this.#images, { recursive: true, mode: 0o700 });
    const saved: Attachment[] = [];
    try {
      for (const { name, type, bytes } of decoded) {
        const id = newId();
        const file = path.join(this.#images, `${id}${IMAGE_EXTENSIONS[type]}`);
        await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
        saved.push({ id, name, type, path: file });
      }
    } catch (error) {
      await removeImages(saved);
      throw error;
    }
    return saved;
  }

  async #withImages(
    uploads: Upload[],
    save: (attachments: Attachment[]) => Promise<Thread>,
  ): Promise<Thread> {
    const attachments = await this.saveImages(uploads);
    try {
      return await save(attachments);
    } catch (error) {
      await removeImages(attachments);
      throw error;
    }
  }

  #change(id: string, change: (thread: Thread) => void): Promise<Thread> {
    return this.#shared.update((data) => {
      const thread = find(data, id);
      change(thread);
      return structuredClone(thread);
    });
  }

  async #anchorFor(file: string, quote: string): Promise<Anchor> {
    const text = await readDocumentText(file).catch(() => {
      throw new CommentError(
        "The file cannot be read, so the quoted text cannot be checked.",
      );
    });
    let anchor: Anchor;
    try {
      anchor = anchorForQuote(text, quote, documentKind(file) ?? "markdown");
    } catch (error) {
      throw new CommentError((error as Error).message);
    }
    if (!isAnchor(anchor))
      throw new CommentError("The quoted text is too long.");
    return anchor;
  }
}

function find(data: CommentData, id: string): Thread {
  const thread = data.threads.find((item) => item.id === id);
  if (!thread) throw new CommentError("Thread not found.");
  return thread;
}

function attach(thread: Thread, anchor: Anchor): void {
  thread.anchor = anchor;
  delete thread.detached;
  delete thread.drawn;
}

function newComment(
  author: Author,
  body: string,
  attachments: Attachment[],
): Comment {
  return {
    id: newId(),
    author,
    body,
    createdAt: Date.now(),
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

async function removeImages(attachments: Attachment[]): Promise<void> {
  await Promise.all(
    attachments.map(({ path: file }) => unlink(file).catch(() => {})),
  );
}
