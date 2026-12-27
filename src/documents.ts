import { randomBytes } from "node:crypto";
import { constants, type FSWatcher, watch } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { OpenedDocument } from "./messages.js";

/** 書き込みの途中を読まないよう、変更の知らせがやむまで待つ時間。 */
const SETTLE_MS = 200;
/** 消えたファイルが戻ったかを確かめる間隔。 */
const MISSING_RETRY_MS = 1000;
/** 途中のディレクトリーがシンボリックリンクのとき、付け替えを確かめる間隔。 */
const LINK_CHECK_MS = 2000;
/** 開いたままにする文書の数。超えたら、使っていない古いものから閉じる。 */
const MAX_DOCUMENTS = 50;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

const KINDS: Record<string, OpenedDocument["kind"]> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".html": "html",
  ".htm": "html",
};

export function documentKind(file: string): OpenedDocument["kind"] | null {
  return KINDS[path.extname(file).toLowerCase()] ?? null;
}

/** 文書を開けない理由。画面は code で文言を選ぶ。 */
export class DocumentError extends Error {
  constructor(
    readonly code:
      | "not-absolute"
      | "not-found"
      | "unsupported"
      | "too-large"
      | "unreadable",
    message: string,
  ) {
    super(message);
  }
}

interface Entry {
  id: string;
  path: string;
  kind: OpenedDocument["kind"];
  version: string;
  /** 見張っている場所。変わったら見張りを付け直す。見張れていないときは空。 */
  source: string;
  watchers: FSWatcher[];
  timer: NodeJS.Timeout | undefined;
}

async function readVersion(file: string): Promise<string> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile())
    throw new DocumentError("not-found", "ファイルが見つかりません");
  if (info.size > MAX_DOCUMENT_BYTES)
    throw new DocumentError("too-large", "ファイルが大きすぎます");
  await access(file, constants.R_OK).catch(() => {
    throw new DocumentError("unreadable", "ファイルを読む権限がありません");
  });
  return `${info.ino}-${info.mtimeMs}-${info.size}`;
}

interface Source {
  /** 見張るファイル。シンボリックリンクなら、リンクと指す先の両方。 */
  files: string[];
  /** 指す先が変わるか、ディレクトリーが作り直されると変わる値。 */
  key: string;
  /** 途中のディレクトリーがシンボリックリンクか。付け替えても、見張りには知らせが来ない。 */
  linked: boolean;
}

async function findSource(file: string): Promise<Source> {
  const target = await realpath(file).catch(() => file);
  const files = [...new Set([file, target])];
  const directories = await Promise.all(
    files.map((item) => stat(path.dirname(item)).catch(() => null)),
  );
  const directory = path.dirname(file);
  return {
    files,
    linked: (await realpath(directory).catch(() => directory)) !== directory,
    key: JSON.stringify([files, directories.map((info) => info?.ino)]),
  };
}

/** 相対パスが、ディレクトリーの中の、名前が . で始まらないファイルを指すか。 */
function isVisibleInside(relative: string): boolean {
  return (
    relative !== "" &&
    !path.isAbsolute(relative) &&
    !relative.split(path.sep).some((part) => part.startsWith("."))
  );
}

/** 開いた文書を、推測できない識別子で管理し、変更を知らせる。 */
export class Documents {
  /** 最後に開いたものが末尾に来る。 */
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<(document: OpenedDocument) => void>();

  /** @throws DocumentError 文書として開けないとき */
  async open(file: string): Promise<OpenedDocument> {
    const expanded = file.startsWith("~/")
      ? path.join(os.homedir(), file.slice(2))
      : file;
    if (!path.isAbsolute(expanded))
      throw new DocumentError(
        "not-absolute",
        "ファイルは絶対パスで指定してください",
      );
    const resolved = path.resolve(expanded);
    const kind = documentKind(resolved);
    if (!kind)
      throw new DocumentError(
        "unsupported",
        "Markdown か HTML のファイルを指定してください",
      );
    const version = await readVersion(resolved);
    const source = await findSource(resolved);
    // 同じファイルを同時に開いても 1 つにまとまるよう、ここから登録までは待たない
    let entry = [...this.#entries.values()].find(
      (item) => item.path === resolved,
    );
    if (entry) this.#entries.delete(entry.id);
    else
      entry = {
        id: randomBytes(16).toString("base64url"),
        path: resolved,
        kind,
        version,
        source: "",
        watchers: [],
        timer: undefined,
      };
    this.#entries.set(entry.id, entry);
    this.#watch(entry, source);
    this.#update(entry, version);
    for (const old of this.#entries.values()) {
      if (this.#entries.size <= MAX_DOCUMENTS) break;
      this.#release(old);
    }
    return this.#describe(entry);
  }

  get(id: string): OpenedDocument | null {
    const entry = this.#entries.get(id);
    return entry ? this.#describe(entry) : null;
  }

  /** 最後に開いたものから並べる。 */
  list(): OpenedDocument[] {
    return [...this.#entries.values()]
      .reverse()
      .map((entry) => this.#describe(entry));
  }

  /** 文書の中身が変わるたびに呼ぶ。返す関数を呼ぶとやめる。 */
  onChange(listener: (document: OpenedDocument) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    for (const entry of this.#entries.values()) this.#release(entry);
  }

  /**
   * 文書と同じディレクトリーか、その下にあるファイルの場所を返す。
   * シンボリックリンクで外へ出るものと、名前が . で始まるものは null にする。
   */
  async resolveNeighbor(id: string, relative: string): Promise<string | null> {
    const entry = this.#entries.get(id);
    if (!entry || relative.includes("\0")) return null;
    const directory = path.dirname(entry.path);
    const file = path.resolve(directory, relative);
    const inside = path.relative(directory, file);
    if (file === entry.path) return file;
    if (!isVisibleInside(inside)) return null;
    try {
      const [root, target] = await Promise.all([
        realpath(directory),
        realpath(file),
      ]);
      return isVisibleInside(path.relative(root, target)) ? target : null;
    } catch {
      return null;
    }
  }

  #describe({ id, path: file, kind, version }: Entry): OpenedDocument {
    return { id, name: path.basename(file), path: file, kind, version };
  }

  /** 見張る場所が変わっていれば、見張りを付け直す。 */
  #watch(entry: Entry, source: Source): void {
    if (entry.source === source.key) return;
    entry.source = source.key;
    for (const watcher of entry.watchers) watcher.close();
    entry.watchers = source.files.flatMap((file) => {
      const watcher = this.#watchFile(entry, file);
      return watcher ? [watcher] : [];
    });
    if (entry.watchers.length < source.files.length) {
      // 見張りの数の上限などで失敗したときは、付け直せるまで一定の間隔で確かめる
      entry.source = "";
      this.#schedule(entry, MISSING_RETRY_MS);
      return;
    }
    // macOS は、見張りを足すと、ほかの見張りも含めて知らせが少しの間途切れる
    for (const watched of this.#entries.values()) this.#schedule(watched);
  }

  /** 別名で書いて置き換えるエディターでも追えるよう、ファイルではなくディレクトリーを見張る。 */
  #watchFile(entry: Entry, file: string): FSWatcher | null {
    const directory = path.dirname(file);
    // Linux は、見張っているディレクトリーが消えると、ディレクトリーの名前を知らせる。
    // macOS は、濁点の分かれ方が渡したパスと違う名前を知らせることがある
    const names = [file, directory].map((item) =>
      path.basename(item).normalize(),
    );
    try {
      const watcher = watch(directory, (_event, changed) => {
        if (changed === null || names.includes(changed.normalize()))
          this.#schedule(entry);
      });
      // Windows は、ディレクトリーごと消されると error になる
      watcher.on("error", () => {
        watcher.close();
        entry.source = "";
        this.#schedule(entry);
      });
      return watcher;
    } catch {
      return null;
    }
  }

  /** 書き込みがやんでから、中身が変わったかを確かめる。 */
  #schedule(entry: Entry, delay = SETTLE_MS): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.#check(entry), delay);
    entry.timer.unref();
  }

  async #check(entry: Entry): Promise<void> {
    const version = await readVersion(entry.path).catch(() => null);
    const source = version === null ? null : await findSource(entry.path);
    if (!this.#entries.has(entry.id)) return;
    if (version === null || source === null) {
      // 表示中の文書はそのまま残し、ファイルが戻るのを待つ。
      // ディレクトリーごと消えたときは、同じ inode で作り直されても見張りを付け直す
      entry.source = "";
      this.#schedule(entry, MISSING_RETRY_MS);
      return;
    }
    if (source.linked) this.#schedule(entry, LINK_CHECK_MS);
    this.#watch(entry, source);
    this.#update(entry, version);
  }

  /** 中身が変わっていれば、開いているすべての画面に知らせる。 */
  #update(entry: Entry, version: string): void {
    if (entry.version === version) return;
    entry.version = version;
    for (const listener of this.#listeners) listener(this.#describe(entry));
  }

  #release(entry: Entry): void {
    clearTimeout(entry.timer);
    for (const watcher of entry.watchers) watcher.close();
    this.#entries.delete(entry.id);
  }
}
