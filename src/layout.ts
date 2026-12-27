import { readFile } from "node:fs/promises";
import { writeAtomically } from "./atomic-file.js";
import type { PaneLayout } from "./messages.js";

const DEFAULT: PaneLayout = {
  readable: true,
  toc: false,
  files: true,
  filesWidth: 260,
  view: "list",
};

/** 知っている項目だけを取り出す。ないか、形の違うものは base の値にする。 */
function pickLayout(value: unknown, base: PaneLayout): PaneLayout {
  const given = (value ?? {}) as Record<string, unknown>;
  const flag = (name: "readable" | "toc" | "files") =>
    typeof given[name] === "boolean" ? (given[name] as boolean) : base[name];
  const { filesWidth, view } = given;
  return {
    readable: flag("readable"),
    toc: flag("toc"),
    files: flag("files"),
    filesWidth:
      typeof filesWidth === "number" && filesWidth >= 160 && filesWidth <= 1000
        ? Math.round(filesWidth)
        : base.filesWidth,
    view:
      view === "list" || view === "folders" || view === "favorites"
        ? view
        : base.view,
  };
}

/**
 * 見せ方の設定。ペインのポートは起動のたびに変わり、ブラウザーの保存は残らないので、ファイルに置く。
 */
export class LayoutFile {
  #saving: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  async read(): Promise<PaneLayout> {
    await this.#saving.catch(() => {});
    return this.#load();
  }

  /** 渡した項目だけを変える。 */
  save(change: unknown): Promise<void> {
    this.#saving = this.#saving
      .catch(() => {})
      .then(async () => {
        const next = pickLayout(change, await this.#load());
        await writeAtomically(this.file, `${JSON.stringify(next, null, 2)}\n`);
      });
    return this.#saving;
  }

  async #load(): Promise<PaneLayout> {
    try {
      return pickLayout(JSON.parse(await readFile(this.file, "utf8")), DEFAULT);
    } catch {
      // まだ保存していないか、壊れているときは、初めの値にする
      return DEFAULT;
    }
  }
}
