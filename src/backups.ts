import { randomBytes } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "./atomic-file.js";

export const BACKUP_LIMIT = 20;

/** 前の控えに付けた時刻。 */
let latest = 0;

/** 名前の順が書いた順になるよう、同じミリ秒に続けて書いた控えの時刻を 1 ミリ秒ずつ進める。 */
function nextStamp(): string {
  latest = Math.max(Date.now(), latest + 1);
  return new Date(latest).toISOString().replaceAll(":", "-");
}

/**
 * 書き換える前の中身を残し、古いものから消して 20 世代に保つ。
 * 控えは保険なので、書けなくても、元の保存は止めない。
 */
export async function keepBackup(
  directory: string,
  name: string,
  text: string,
): Promise<void> {
  try {
    const stamp = nextStamp();
    const id = randomBytes(3).toString("hex");
    await writeAtomically(
      path.join(directory, `${name}-${stamp}-${id}.json`),
      text,
    );
    const kept = (await readdir(directory))
      .filter((file) => file.startsWith(`${name}-`) && file.endsWith(".json"))
      .sort();
    await Promise.all(
      kept
        .slice(0, -BACKUP_LIMIT)
        .map((file) => unlink(path.join(directory, file)).catch(() => {})),
    );
  } catch (error) {
    console.error(error);
  }
}
