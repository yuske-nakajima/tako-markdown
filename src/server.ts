import { createServer } from "node:http";
import path from "node:path";
import { createPluginRuntime } from "@yuske-nakajima/tako-plugin-kit/runtime";
import { CommentStore } from "./comment-store.js";
import { dataDirectory } from "./data-directory.js";
import { Documents } from "./documents.js";
import { createHandler } from "./handler.js";
import { LayoutFile } from "./layout.js";
import { readWebFiles, VERSION } from "./package-info.js";

/** 右のペインの画面と、開いた文書を返すサーバーを動かす。 */
export async function startServer(): Promise<void> {
  const runtime = createPluginRuntime({ version: VERSION });
  const data = dataDirectory();
  const handle = createHandler(
    new Documents(),
    await readWebFiles(),
    new LayoutFile(path.join(data, "layout.json")),
    new CommentStore(data),
  );
  const server = createServer((request, response) => {
    if (runtime.handleHealth(request, response)) return;
    void handle(request, response);
  });
  await runtime.listen(server);
}
