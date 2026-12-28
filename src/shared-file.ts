import { randomBytes } from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import {
  link,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { writeAtomically } from "./atomic-file.js";

/** ロックを持つのは読み書きの間だけなので、これより古いものは、途中で止まったプロセスの残り。 */
const STALE_LOCK_MS = 10_000;
const LOCK_RETRY_MS = 20;
const LOCK_WAIT_MS = 15_000;
const WATCH_INTERVAL_MS = 500;

const ignoreMissing = (error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return null;
};

async function removeStaleLock(file: string): Promise<void> {
  const seen = await stat(file).catch(ignoreMissing);
  if (!seen || Date.now() - seen.mtimeMs < STALE_LOCK_MS) return;
  const taken = `${file}.${randomBytes(6).toString("hex")}`;
  await rename(file, taken).catch(ignoreMissing);
  const info = await stat(taken).catch(ignoreMissing);
  // 確かめたあとに、ほかのプロセスが取り直したロックを動かしてしまったら、元に戻す
  // 消した inode の番号はすぐ使い回されることがあるので、時刻も比べる
  if (info && (info.ino !== seen.ino || info.mtimeMs !== seen.mtimeMs))
    await link(taken, file).catch(() => {});
  await unlink(taken).catch(ignoreMissing);
}

async function withLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await (await open(file, "wx", 0o600)).close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() > deadline)
        throw new Error("ほかのプロセスがデータを使っています");
      await removeStaleLock(file);
      await delay(LOCK_RETRY_MS);
    }
  }
  try {
    return await run();
  } finally {
    await unlink(file).catch(ignoreMissing);
  }
}

/** サーバー、MCP、コマンドの別々のプロセスが、同時に読み書きする JSON のファイル。 */
export class SharedFile<T> {
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly file: string,
    private readonly initial: () => T,
    private readonly isValid: (value: unknown) => value is T,
  ) {}

  /** @throws 中身が壊れているとき。空として扱うと、次の書き込みで消してしまう */
  async read(): Promise<T> {
    const text = await readFile(this.file, "utf8").catch(ignoreMissing);
    if (text === null) return this.initial();
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    if (this.isValid(value)) return value;
    throw new Error(`データを読めません: ${path.basename(this.file)}`);
  }

  /**
   * 読んで、変えて、書く。change が誤りを投げたら、何も書かない。
   * @param change 渡した値を直接書き換える
   * @param beforeWrite 書く前に、ロックを持ったまま行うこと
   */
  update<R>(
    change: (value: T) => R | Promise<R>,
    beforeWrite?: (previous: string | null) => Promise<void>,
  ): Promise<R> {
    const next = this.#queue.then(() =>
      withLock(`${this.file}.lock`, async () => {
        const value = await this.read();
        const before = JSON.stringify(value);
        const result = await change(value);
        if (JSON.stringify(value) !== before) {
          await beforeWrite?.(
            await readFile(this.file, "utf8").catch(ignoreMissing),
          );
          await writeAtomically(
            this.file,
            `${JSON.stringify(value, null, 2)}\n`,
          );
        }
        return result;
      }),
    );
    this.#queue = next.catch(() => {});
    return next;
  }

  /** どのプロセスが書いても呼ぶ。返す関数を呼ぶとやめる。 */
  watch(listener: () => void): () => void {
    return watchPath(this.file, listener);
  }
}

/** ファイルの中身が変わるか、消えるか、できると呼ぶ。まだないファイルも見張れる。 */
export function watchPath(file: string, listener: () => void): () => void {
  const changed = (
    current: { mtimeMs: number; size: number; ino: number },
    previous: { mtimeMs: number; size: number; ino: number },
  ) => {
    if (
      current.mtimeMs !== previous.mtimeMs ||
      current.size !== previous.size ||
      current.ino !== previous.ino
    )
      listener();
  };
  watchFile(file, { interval: WATCH_INTERVAL_MS }, changed);
  return () => unwatchFile(file, changed);
}
