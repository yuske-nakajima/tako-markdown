import path from "node:path";
import { SharedFile } from "./shared-file.js";

const LIMIT = 20;

interface OpenedData {
  version: 1;
  /** 最後に開いたものから並べた場所。先頭が、画面に出しているもの。 */
  paths: string[];
}

function isOpenedData(value: unknown): value is OpenedData {
  const data = value as Partial<OpenedData> | null;
  return (
    data?.version === 1 &&
    Array.isArray(data.paths) &&
    data.paths.every((item) => typeof item === "string")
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

  add(file: string): Promise<void> {
    return this.#shared.update((data) => {
      data.paths = [file, ...data.paths.filter((item) => item !== file)].slice(
        0,
        LIMIT,
      );
    });
  }
}
