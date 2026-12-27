import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** 利用者がやめたときの、osascript の誤りの番号。 */
const CANCELED = "-128";

const FILES = `set chosen to choose file of type {"public.html", "net.daringfireball.markdown"} with multiple selections allowed
set answer to ""
repeat with item_ in chosen
  set answer to answer & POSIX path of item_ & (character id 0)
end repeat
return answer`;
const FOLDER = "return POSIX path of (choose folder)";

/** ファイルを選ぶ OS の画面を出せるか。ブラウザーの選択では、ファイルの場所がわからない。 */
export const hasPicker = process.platform === "darwin";

/** @returns 選んだ場所。やめたときは空 */
export async function pick(kind: "files" | "folder"): Promise<string[]> {
  try {
    const { stdout } = await run("/usr/bin/osascript", [
      "-e",
      kind === "files" ? FILES : FOLDER,
    ]);
    return stdout
      .replace(/\n$/, "")
      .split("\0")
      .filter((file) => file !== "");
  } catch (error) {
    if (String((error as { stderr?: string }).stderr).includes(CANCELED))
      return [];
    throw error;
  }
}
