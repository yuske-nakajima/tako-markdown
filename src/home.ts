import os from "node:os";
import path from "node:path";

/** 先頭の ~ を、ホームディレクトリーに置き換える。 */
export function expandHome(file: string): string {
  return file === "~" || file.startsWith("~/")
    ? path.join(os.homedir(), file.slice(1))
    : file;
}
