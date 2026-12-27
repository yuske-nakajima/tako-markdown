import { createServer } from "node:http";
import { createPluginRuntime } from "@yuske-nakajima/tako-plugin-kit/runtime";
import { Documents } from "./documents.js";
import { createHandler } from "./handler.js";
import { readWebFiles, VERSION } from "./package-info.js";

/** 右のペインの画面と、開いた文書を返すサーバーを動かす。 */
export async function startServer(): Promise<void> {
  const runtime = createPluginRuntime({ version: VERSION });
  const handle = createHandler(new Documents(), await readWebFiles());
  const server = createServer((request, response) => {
    if (runtime.handleHealth(request, response)) return;
    void handle(request, response);
  });
  await runtime.listen(server);
}
