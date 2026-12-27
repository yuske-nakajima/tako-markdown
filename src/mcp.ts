import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import {
  agentAuthor,
  describeThread,
  describeUnlinked,
  RELINK_GUIDE,
  REPLY_GUIDE,
} from "./agent.js";
import { CommentStore, findUnlinked } from "./comment-store.js";
import { COMMENT_LIMITS } from "./comments.js";
import { dataDirectory } from "./data-directory.js";
import { DocumentError, documentKind } from "./documents.js";
import { OpenedFiles } from "./opened-files.js";
import { VERSION } from "./package-info.js";
import { collectImages } from "./reply.js";
import { absolutePath, CHANGE, READ, run } from "./tool.js";
import { WorkspaceStore } from "./workspace-store.js";
import {
  registerWorkspaces,
  workspaceInstructions,
} from "./workspace-tools.js";

const threadId = z.string().min(1).describe("Thread ID");
const file = absolutePath.describe("Absolute path of the document");
const body = z.string().max(COMMENT_LIMITS.body);
const attachments = z
  .array(z.string().min(1))
  .max(COMMENT_LIMITS.images)
  .optional()
  .describe("Absolute paths of local images to attach");

function registerComments(server: McpServer, comments: CommentStore): void {
  const unlinkedOn = async (document: string) =>
    describeUnlinked(await findUnlinked(await comments.list(document)));

  server.registerTool(
    "list_comment_threads",
    {
      title: "List comment threads",
      description:
        "Lists the user's comment threads on Markdown and HTML documents, with the commented passage and every comment. Omit path for all documents. needsReply marks threads whose latest comment is the user's.",
      inputSchema: z.object({
        path: file.optional(),
        includeResolved: z
          .boolean()
          .optional()
          .describe("Also return resolved threads. Defaults to false"),
      }),
      annotations: READ,
    },
    ({ path: document, includeResolved }) =>
      run(async () => {
        const threads = document
          ? await comments.list(document)
          : (await comments.read()).threads;
        const listed = threads.filter(
          ({ resolved }) => includeResolved || !resolved,
        );
        return {
          threads: listed.map(describeThread),
          unlinked: describeUnlinked(await findUnlinked(listed)),
        };
      }),
  );

  server.registerTool(
    "get_comment_thread",
    {
      title: "Read a comment thread",
      description:
        "Reads one thread: the document's path, the commented passage, every comment, and the local paths of attached images.",
      inputSchema: z.object({ threadId }),
      annotations: READ,
    },
    ({ threadId: id }) =>
      run(async () => describeThread(await comments.get(id))),
  );

  server.registerTool(
    "create_comment_thread",
    {
      title: "Comment on a document",
      description: `Starts a comment thread the user sees beside the document. Quote a passage that appears once in the document, or omit quote to comment on the whole document. ${REPLY_GUIDE}`,
      inputSchema: z.object({
        path: file,
        body,
        quote: z.string().min(1).optional(),
        attachments,
      }),
      annotations: CHANGE,
    },
    ({ path: document, body: text, quote, attachments: files }) =>
      run(async () => {
        if (!documentKind(document))
          throw new DocumentError(
            "unsupported",
            "Only Markdown and HTML files can have comments.",
          );
        const reply = await collectImages(text, files);
        const thread = await comments.create(
          document,
          quote === undefined ? null : { quote },
          agentAuthor(),
          reply.body,
          reply.uploads,
        );
        return { threadId: thread.id };
      }),
  );

  server.registerTool(
    "reply_comment_thread",
    {
      title: "Reply in a comment thread",
      description: `Answers the user in a thread. If you moved or rewrote the commented passage, pass quote with the passage as it is now to move the thread there. unlinked in the result lists threads on this document whose passage can no longer be found. ${REPLY_GUIDE}`,
      inputSchema: z.object({
        threadId,
        body,
        quote: z.string().min(1).optional(),
        attachments,
      }),
      annotations: CHANGE,
    },
    ({ threadId: id, body: text, quote, attachments: files }) =>
      run(async () => {
        const reply = await collectImages(text, files);
        const thread = await comments.reply(
          id,
          agentAuthor(),
          reply.body,
          reply.uploads,
          quote,
        );
        return { threadId: id, unlinked: await unlinkedOn(thread.path) };
      }),
  );

  server.registerTool(
    "relink_comment_threads",
    {
      title: "Move comment threads to their passages",
      description: `Moves threads without adding a comment. ${RELINK_GUIDE}`,
      inputSchema: z.object({
        links: z
          .array(
            z.union([
              z.object({ threadId, quote: z.string().min(1) }),
              z.object({ threadId, detach: z.literal(true) }),
            ]),
          )
          .min(1)
          .max(COMMENT_LIMITS.links),
      }),
      annotations: { ...CHANGE, idempotentHint: true },
    },
    ({ links }) =>
      run(async () => {
        const results: object[] = [];
        for (const link of links) {
          try {
            if ("detach" in link) await comments.detach(link.threadId);
            else await comments.relink(link.threadId, link.quote);
            results.push({ threadId: link.threadId, ok: true });
          } catch (error) {
            results.push({
              threadId: link.threadId,
              ok: false,
              message: (error as Error).message,
            });
          }
        }
        return { results };
      }),
  );

  server.registerTool(
    "resolve_comment_thread",
    {
      title: "Resolve a comment thread",
      description:
        "Marks a thread as resolved, or reopens it with resolved: false. Resolve a thread only when the user asked you to; otherwise reply and let the user decide.",
      inputSchema: z.object({ threadId, resolved: z.boolean().optional() }),
      annotations: { ...CHANGE, idempotentHint: true },
    },
    ({ threadId: id, resolved = true }) =>
      run(async () => {
        await comments.resolve(id, resolved);
        return { threadId: id, resolved };
      }),
  );
}

/** @param guide 利用者が書いた、振り分けの方針 */
export function createMcpServer(
  directory = dataDirectory(),
  guide?: string,
): McpServer {
  const server = new McpServer(
    { name: "tako-markdown", version: VERSION },
    { instructions: workspaceInstructions(guide) },
  );
  registerWorkspaces(
    server,
    new WorkspaceStore(directory),
    new OpenedFiles(directory),
  );
  registerComments(server, new CommentStore(directory));
  return server;
}

/** Claude Code と tako が、別々のプロセスとして起動する。両方で使う状態を変数に持たない。 */
export async function startMcp(): Promise<void> {
  const directory = dataDirectory();
  // 一覧を読めなくても、コメントのツールは使える
  const data = await new WorkspaceStore(directory).read().catch(() => null);
  await createMcpServer(directory, data?.guide).connect(
    new StdioServerTransport(),
  );
}
