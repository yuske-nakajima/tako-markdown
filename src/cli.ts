#!/usr/bin/env node
import { startMcp } from "./mcp.js";
import { runReview } from "./review.js";
import { startServer } from "./server.js";
import { runImport } from "./zatto-command.js";

/** 使い方の誤りや断られた操作を、呼び出しの経路なしで出す。 */
function report(error: Error): void {
  console.error(error.message);
  process.exitCode = 1;
}

const COMMANDS: Record<string, () => Promise<void>> = {
  // 宣言の server が動かす。tako が起動の引数を後ろに足す
  server: startServer,
  // .mcp.json が動かす
  mcp: startMcp,
  // エージェントが、利用者のコメントを待つ
  review: () => runReview(process.argv.slice(3)).catch(report),
  // 画面を使わずに、zatto のデータを写す
  "import-zatto": () => runImport(process.argv.slice(3)).catch(report),
};

const command = COMMANDS[process.argv[2] ?? ""];
if (command) await command();
else {
  console.error("使い方: tako-markdown <server | mcp | review | import-zatto>");
  process.exitCode = 2;
}
