import os from "node:os";
import path from "node:path";
import { DATA_DIRECTORY_ENV } from "@yuske-nakajima/tako-plugin-kit/runtime";

/** tako が場所を渡すのはサーバーだけなので、MCP とコマンドは、tako の決まった場所を使う。 */
export function dataDirectory(env = process.env): string {
  return (
    env[DATA_DIRECTORY_ENV] || path.join(os.homedir(), ".tako/data/markdown")
  );
}
