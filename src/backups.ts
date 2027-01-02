import { randomBytes } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "./atomic-file.js";

export const BACKUP_LIMIT = 20;

/** 控えの名前を、古い順に並べる。置き場がまだなければ空。 */
async function list(directory: string, name: string): Promise<string[]> {
  const files = await readdir(directory).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return files
    .filter((file) => file.startsWith(`${name}-`) && file.endsWith(".json"))
    .sort();
}

/**
 * 控えの名前に付ける時刻。名前の順が書いた順になるよう、最後の控えより後にする。
 * 続けて書くと同じミリ秒になり、時計が戻ることもある。
 */
function stampAfter(last: string | undefined): string {
  const found = last?.match(
    /(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}\.\d{3}Z)/,
  );
  const previous = found
    ? Date.parse(`${found[1]}:${found[2]}:${found[3]}`)
    : Number.NaN;
  const time = Number.isNaN(previous)
    ? Date.now()
    : Math.max(Date.now(), previous + 1);
  return new Date(time).toISOString().replaceAll(":", "-");
}

/**
 * 書き換える前の中身を残し、古いものから消して 20 世代に保つ。
 * 控えは保険なので、書けなくても、元の保存は止めない。
 * 最後の控えを見て名前を決めるので、ほかのプロセスと同時に書かないよう、ロックの中で呼ぶ。
 */
export async function keepBackup(
  directory: string,
  name: string,
  text: string,
): Promise<void> {
  try {
    const stamp = stampAfter((await list(directory, name)).at(-1));
    const id = randomBytes(3).toString("hex");
    await writeAtomically(
      path.join(directory, `${name}-${stamp}-${id}.json`),
      text,
    );
    const kept = await list(directory, name);
    await Promise.all(
      kept
        .slice(0, -BACKUP_LIMIT)
        .map((file) => unlink(path.join(directory, file)).catch(() => {})),
    );
  } catch (error) {
    console.error(error);
  }
}
