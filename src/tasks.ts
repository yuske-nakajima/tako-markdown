import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { writeAtomically } from "./atomic-file.js";

interface Task {
  /** かっこの中の文字の位置。 */
  offset: number;
  checked: boolean;
}

const TASK =
  /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t]|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** 描いたときの中身と、書き戻すときの中身が同じかを確かめるための値。 */
export function revisionOf(source: string): string {
  return createHash("sha256").update(source).digest("hex");
}

/** チェックの印を、文書に出てくる順に並べる。描いた数と違うときは、描く側が操作を止める。 */
export function findTasks(source: string): Task[] {
  const tasks: Task[] = [];
  let fence: string | null = null;
  let offset = 0;
  for (const line of source.split(/(?<=\n)/)) {
    const marker = FENCE.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker.charAt(0);
      else if (marker.startsWith(fence)) fence = null;
    } else if (fence === null) {
      const [, before = "", state] = TASK.exec(line) ?? [];
      if (state !== undefined)
        tasks.push({
          offset: offset + before.length + 1,
          checked: state !== " ",
        });
    }
    offset += line.length;
  }
  return tasks;
}

/** @returns 印を 1 つ変えた文。その番号の印がなければ null */
export function setTask(
  source: string,
  index: number,
  checked: boolean,
): string | null {
  const task = findTasks(source)[index];
  if (!task) return null;
  if (task.checked === checked) return source;
  return `${source.slice(0, task.offset)}${checked ? "x" : " "}${source.slice(task.offset + 1)}`;
}

let pending: Promise<unknown> = Promise.resolve();

/**
 * チェックの印を 1 つだけファイルに書き戻す。続けて押されても、1 つずつ順に書く。
 * @returns 書いたあとの revision。描いたあとに中身が変わっていれば、書かずに null
 */
export function writeTask(
  file: string,
  index: number,
  checked: boolean,
  revision: string,
): Promise<string | null> {
  const next = pending.then(async () => {
    // シンボリックリンクそのものを置き換えないよう、指す先に書く
    const target = await realpath(file);
    const content = await readFile(target);
    const source = content.toString("utf8");
    // UTF-8 でない文字は読むと別の文字になり、書き戻すと壊れる
    if (!Buffer.from(source, "utf8").equals(content)) return null;
    if (revisionOf(source) !== revision) return null;
    const updated = setTask(source, index, checked);
    if (updated === null) return null;
    if (updated !== source) {
      const { mode } = await stat(target);
      await writeAtomically(target, updated, mode);
    }
    return revisionOf(updated);
  });
  pending = next.catch(() => {});
  return next;
}
