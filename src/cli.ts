#!/usr/bin/env node
import { startMcp } from "./mcp.js";
import { runReview } from "./review.js";
import { startServer } from "./server.js";

const COMMANDS: Record<string, () => Promise<void>> = {
  // 宣言の server が動かす。tako が起動の引数を後ろに足す
  server: startServer,
  // .mcp.json が動かす
  mcp: startMcp,
  // エージェントが、利用者のコメントを待つ
  review: () =>
    runReview(process.argv.slice(3)).catch((error: Error) => {
      console.error(error.message);
      process.exitCode = 1;
    }),
};

const command = COMMANDS[process.argv[2] ?? ""];
if (command) await command();
else {
  console.error("使い方: tako-markdown <server | mcp | review>");
  process.exitCode = 2;
}
