import { createHmac, randomBytes } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import type { Tokens } from "marked";
import { writeAtomically } from "./atomic-file.js";
import { readBlocks } from "./blocks.js";

interface Task {
  /** かっこの中の文字の位置。 */
  offset: number;
  checked: boolean;
}

/** 項目の先頭の行。引用と一覧の記号が、いくつか重なることがある。 */
const TASK =
  /^(\uFEFF?(?:[ \t]*(?:>|[-*+]|\d{1,9}[.)]))+[ \t]+)\[([ xX])\](?=[ \t]|$)/;

/** Markdown から移った先のページが、ファイルの中身から値を作って書き戻しを頼めないようにする。 */
const KEY = randomBytes(32);

/** 描いたときの中身と、書き戻すときの中身が同じかを確かめるための値。 */
export function revisionOf(source: string): string {
  return createHmac("sha256", KEY).update(source).digest("hex");
}

/**
 * チェックの印を、文書に出てくる順に並べる。
 * @returns 描いた項目のどれかで、元の文の印の場所を決められないときは null
 */
export function findTasks(source: string): Task[] | null {
  const rows = [...source.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g)];
  const tasks: Task[] = [];
  const used = new Set<number>();
  for (const [token, line] of readBlocks(source).lines) {
    const item = token as Partial<Tokens.ListItem>;
    if (item.type !== "list_item" || !item.task) continue;
    const row = rows[line - 1];
    const [, before, state] = TASK.exec(row?.[1] ?? "") ?? [];
    if (!row || before === undefined || used.has(line)) return null;
    used.add(line);
    const checked = state !== " ";
    if (checked !== (item.checked === true)) return null;
    tasks.push({ offset: row.index + before.length + 1, checked });
  }
  return tasks;
}

/** @returns 印を 1 つ変えた文。その番号の印がなければ null */
export function setTask(
  source: string,
  index: number,
  checked: boolean,
): string | null {
  const task = findTasks(source)?.[index];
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
