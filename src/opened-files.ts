import path from "node:path";
import { SharedFile } from "./shared-file.js";

const LIMIT = 20;
const KNOWN_LIMIT = 1000;

interface OpenedData {
  version: 1;
  /** 最後に開いたものから並べた場所。先頭が、画面に出しているもの。 */
  paths: string[];
  /** paths から外れたあとも残す、開いたことのある場所。ブラウザーの履歴から開き直してよいかを照らす。 */
  known?: string[];
}

const isPaths = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function isOpenedData(value: unknown): value is OpenedData {
  const data = value as Partial<OpenedData> | null;
  return (
    data?.version === 1 &&
    isPaths(data.paths) &&
    (data.known === undefined || isPaths(data.known))
  );
}

/** 開いた文書。MCP が画面の文書を知り、サーバーが起動し直したあとに戻すために、ファイルに残す。 */
export class OpenedFiles {
  readonly #shared: SharedFile<OpenedData>;

  constructor(directory: string) {
    this.#shared = new SharedFile<OpenedData>(
      path.join(directory, "opened.json"),
      () => ({ version: 1, paths: [] }),
      isOpenedData,
    );
  }

  async read(): Promise<string[]> {
    return (await this.#shared.read()).paths;
  }

  /** 開いたことのあるファイルか。 */
  async has(file: string): Promise<boolean> {
    const { paths, known = [] } = await this.#shared.read();
    return paths.includes(file) || known.includes(file);
  }

  add(file: string): Promise<void> {
    return this.#shared.update((data) => {
      const others = (paths: string[]) => paths.filter((item) => item !== file);
      data.known = [file, ...others(data.known ?? data.paths)].slice(
        0,
        KNOWN_LIMIT,
      );
      data.paths = [file, ...others(data.paths)].slice(0, LIMIT);
    });
  }
}
