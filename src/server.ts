import { createServer } from "node:http";
import path from "node:path";
import { createPluginRuntime } from "@yuske-nakajima/tako-plugin-kit/runtime";
import { CommentStore } from "./comment-store.js";
import { Conversations } from "./conversations.js";
import { dataDirectory, isTakoRunning } from "./data-directory.js";
import { Documents } from "./documents.js";
import { createHandler } from "./handler.js";
import { LayoutFile } from "./layout.js";
import { OpenedFiles } from "./opened-files.js";
import { readWebFiles, VERSION } from "./package-info.js";
import { WorkspaceStore } from "./workspace-store.js";

/** 右のペインの画面と、開いた文書を返すサーバーを動かす。 */
export async function startServer(): Promise<void> {
  const runtime = createPluginRuntime({ version: VERSION });
  const data = dataDirectory();
  const documents = new Documents();
  const workspaces = new WorkspaceStore(data);
  const opened = new OpenedFiles(data);
  // 前に開いていた文書を戻す。壊れた記録や、なくなった文書は飛ばす
  for (const file of (await opened.read().catch(() => [])).toReversed())
    await documents.open(file).catch(() => {});
  documents.onChange(
    (document) =>
      void workspaces.refreshTitle(document.path).catch(console.error),
  );
  const conversations = new Conversations(
    data,
    runtime.readEvents,
    isTakoRunning,
  );
  void conversations.forgetMessages().catch(console.error);
  const handle = createHandler({
    documents,
    web: await readWebFiles(),
    layout: new LayoutFile(path.join(data, "layout.json")),
    comments: new CommentStore(data),
    conversations,
    workspaces,
    opened,
  });
  const server = createServer((request, response) => {
    if (runtime.handleHealth(request, response)) return;
    if (
      runtime.handleEvents(request, response, (event) =>
        conversations.receive(event),
      )
    )
      return;
    void handle(request, response);
  });
  await runtime.listen(server);
}
