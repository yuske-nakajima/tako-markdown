import path from "node:path";
import { CommentStore } from "./comment-store.js";
import { dataDirectory } from "./data-directory.js";
import { WorkspaceStore } from "./workspace-store.js";
import { importZatto, zattoDirectory } from "./zatto.js";

export const IMPORT_USAGE = `使い方:
  tako-markdown import-zatto [<zatto のデータのディレクトリー>]

zatto のワークスペース、お気に入り、振り分け、コメントを写します。zatto のデータは変えません。
すでに写したものは飛ばします。ディレクトリーを省くと ~/.config/zatto から読みます。`;

/** @throws 引数が違うか、zatto のデータを読めないとき */
export async function runImport(argv: string[]): Promise<void> {
  const [directory, ...extra] = argv;
  if (extra.length > 0 || directory?.startsWith("-"))
    throw new Error(IMPORT_USAGE);
  const data = dataDirectory();
  const result = await importZatto(
    new WorkspaceStore(data),
    new CommentStore(data),
    directory === undefined ? zattoDirectory() : path.resolve(directory),
  );
  console.log(
    `ファイル ${result.files} 件、コメントのスレッド ${result.threads} 件を取り込みました。`,
  );
  if (result.lostImages > 0)
    console.log(`写せなかった画像: ${result.lostImages} 件`);
  if (result.lostThreads > 0)
    console.log(`読めないので飛ばしたスレッド: ${result.lostThreads} 件`);
  for (const file of result.skipped)
    console.log(`開けない種類なので飛ばしました: ${file}`);
}
