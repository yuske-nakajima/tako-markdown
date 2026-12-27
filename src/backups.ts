import { randomBytes } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { writeAtomically } from "./atomic-file.js";

export const BACKUP_LIMIT = 20;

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
    const stamp = new Date().toISOString().replaceAll(":", "-");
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
