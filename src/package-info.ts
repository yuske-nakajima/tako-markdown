import { readFile } from "node:fs/promises";
import type { WebFiles } from "./handler.js";

const { version }: { version: string } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

export const VERSION = version;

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
  // スクリプトとスタイルは HTML の中に入っている
  const pane = await readFile(
    new URL("../dist/web/pane/index.html", import.meta.url),
    "utf8",
  );
  return { pane, assets: new Map(assets) };
}
