import { readFile } from "node:fs/promises";
import type { WebFiles } from "./handler.js";

const { version }: { version: string } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

export const VERSION = version;

/** ビルドした画面の HTML を読む。スクリプトとスタイルは HTML の中に入っている。 */
export function readPage(name: "pane" | "message"): Promise<string> {
  return readFile(
    new URL(`../dist/web/${name}/index.html`, import.meta.url),
    "utf8",
  );
}

/** ペインの画面と、文書の枠の中で使うファイルを読む。 */
export async function readWebFiles(): Promise<WebFiles> {
  const read = async (directory: string, name: string) =>
    [
      name,
      await readFile(
        new URL(`../dist/web/scripts/${directory}/${name}`, import.meta.url),
      ),
    ] as const;
  const assets = await Promise.all([
    read("document", "document.js"),
    read("document", "document.css"),
    read("diagram", "diagram.js"),
  ]);
  return { pane: await readPage("pane"), assets: new Map(assets) };
}
