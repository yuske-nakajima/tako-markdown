import { readFile } from "node:fs/promises";
import { writeAtomically } from "./atomic-file.js";
import type { Layout } from "./messages.js";

const DEFAULT: Layout = { readable: true, toc: false };

export function isLayout(value: unknown): value is Layout {
  if (typeof value !== "object" || value === null) return false;
  const { readable, toc } = value as Record<string, unknown>;
  return typeof readable === "boolean" && typeof toc === "boolean";
}

/**
 * 見せ方の設定。ペインのポートは起動のたびに変わり、ブラウザーの保存は残らないので、ファイルに置く。
 */
export class LayoutFile {
  #saving: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  async read(): Promise<Layout> {
    await this.#saving.catch(() => {});
    try {
      const value: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (isLayout(value)) return { readable: value.readable, toc: value.toc };
    } catch {
      // まだ保存していないか、壊れているときは、初めの値にする
    }
    return DEFAULT;
  }

  save({ readable, toc }: Layout): Promise<void> {
    const text = `${JSON.stringify({ readable, toc }, null, 2)}\n`;
    this.#saving = this.#saving
      .catch(() => {})
      .then(() => writeAtomically(this.file, text));
    return this.#saving;
  }
}
