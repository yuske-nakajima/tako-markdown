import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type CommentStore,
  type ImportedThread,
  isImage,
  isThread,
} from "./comment-store.js";
import { type Author, COMMENT_LIMITS, type Upload } from "./comments.js";
import { documentKey } from "./document-text.js";
import { documentKind } from "./documents.js";
import { WorkspaceError, type WorkspaceStore } from "./workspace-store.js";
import {
  orderedFavorites,
  WORKSPACE_LIMITS,
  type Workspace,
  type WorkspaceData,
  type WorkspaceEntry,
  type ZattoResult,
} from "./workspaces.js";

const isText = (value: unknown): value is string => typeof value === "string";

interface ZattoWorkspace extends Omit<Workspace, "entries"> {
  entries: Array<Omit<WorkspaceEntry, "path"> & { absPath: string }>;
}

interface ZattoLists {
  activeWorkspaceId: string;
  workspaces: ZattoWorkspace[];
  routing?: { guide?: unknown };
}

interface ZattoThread {
  id: string;
  entryId: string;
  anchor: ImportedThread["anchor"];
  detached?: boolean;
  resolved: boolean;
  createdAt: number;
  comments: Array<{
    id: string;
    author: { kind: "user" | "llm"; session?: string; client?: string };
    body: string;
    createdAt: number;
    attachments?: Array<{ name: string; type: string; path: string }>;
  }>;
}

/** zatto のデータの場所。zatto と同じ環境変数で変えられる。 */
export function zattoDirectory(env = process.env): string {
  return env.ZATTO_SESSION_FILE
    ? path.dirname(env.ZATTO_SESSION_FILE)
    : path.join(os.homedir(), ".config/zatto");
}

/** 複数のワークスペースを持つ版は workspaces.json、持たない版は session.json に一覧を残す。 */
const LIST_FILES = ["workspaces.json", "session.json"];

export async function hasZatto(directory = zattoDirectory()): Promise<boolean> {
  for (const name of LIST_FILES)
    if (await stat(path.join(directory, name)).catch(() => null)) return true;
  return false;
}

async function readJson(file: string): Promise<unknown> {
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(source);
  } catch {
    throw invalid(file);
  }
}

const invalid = (file: string) =>
  new WorkspaceError(
    `The zatto data cannot be read: ${path.basename(file)}`,
    "not-zatto",
  );

function isZattoWorkspace(value: unknown): value is ZattoWorkspace {
  const workspace = value as Partial<ZattoWorkspace> | null;
  return (
    typeof workspace?.id === "string" &&
    typeof workspace.name === "string" &&
    Array.isArray(workspace.entries) &&
    workspace.entries.every(
      (entry) =>
        typeof entry?.id === "string" &&
        typeof entry.absPath === "string" &&
        path.isAbsolute(entry.absPath) &&
        typeof entry.title === "string" &&
        typeof entry.addedAt === "number",
    )
  );
}

async function readLists(directory: string): Promise<ZattoLists> {
  for (const name of LIST_FILES) {
    const file = path.join(directory, name);
    const value = (await readJson(file)) as
      | (Partial<ZattoLists> & { version?: number; entries?: unknown })
      | null
      | undefined;
    if (value === undefined) continue;
    const lists =
      value?.version === undefined
        ? {
            activeWorkspaceId: "default",
            workspaces: [
              { id: "default", name: "Default", entries: value?.entries },
            ],
          }
        : value;
    if (
      (value?.version !== undefined && value.version !== 2) ||
      !Array.isArray(lists.workspaces) ||
      !lists.workspaces.every(isZattoWorkspace)
    )
      throw invalid(file);
    return lists as ZattoLists;
  }
  throw new WorkspaceError(
    `There is no zatto data in ${directory}.`,
    "no-zatto",
  );
}

async function readThreads(directory: string): Promise<ZattoThread[]> {
  const file = path.join(directory, "threads.json");
  const value = (await readJson(file)) as
    | { version?: number; threads?: ZattoThread[] }
    | null
    | undefined;
  if (value === undefined) return [];
  if (value?.version !== 1 || !Array.isArray(value.threads))
    throw invalid(file);
  return value.threads;
}

/** 変換に要る形か。残りの形は、変換したあとに確かめる。 */
function isConvertible(thread: ZattoThread | null): thread is ZattoThread {
  return (
    isText(thread?.id) &&
    Array.isArray(thread.comments) &&
    thread.comments.every(
      (comment) =>
        (comment?.author?.kind === "user" || comment?.author?.kind === "llm") &&
        isText(comment.body) &&
        (comment.attachments === undefined ||
          (Array.isArray(comment.attachments) &&
            comment.attachments.every(
              (image) =>
                isText(image?.name) && isText(image.type) && isText(image.path),
            ))),
    )
  );
}

/** お気に入りは、すでにあるものの後ろに、zatto での順で足す。 */
function addEntries(
  workspace: Workspace,
  entries: ZattoWorkspace["entries"],
): number {
  const known = new Set(workspace.entries.map((entry) => entry.path));
  const added: WorkspaceEntry[] = [];
  for (const { id, absPath, title, addedAt, ...rest } of entries) {
    if (known.has(absPath)) continue;
    known.add(absPath);
    added.push({
      id,
      path: absPath,
      title,
      addedAt,
      ...(rest.favorite === true ? { favorite: true } : {}),
      ...(typeof rest.favoriteRank === "number"
        ? { favoriteRank: rest.favoriteRank }
        : {}),
    });
  }
  const favorites = [
    ...orderedFavorites(workspace.entries),
    ...orderedFavorites(added),
  ];
  for (const [index, entry] of favorites.entries()) entry.favoriteRank = index;
  workspace.entries.push(...added);
  return added.length;
}

/** すでにあるワークスペースの名前や説明は変えず、足りないものだけを足す。 */
function mergeLists(data: WorkspaceData, lists: ZattoLists): number {
  // まだ何も入れていなければ、選んでいるワークスペースも zatto に合わせる
  const isNew =
    data.workspaces.length === 1 && data.workspaces[0]?.entries.length === 0;
  const linked = new Set(
    data.workspaces.flatMap(({ directories = [] }) => directories),
  );
  let count = 0;
  for (const source of lists.workspaces) {
    let workspace = data.workspaces.find(({ id }) => id === source.id);
    if (!workspace) {
      workspace = { id: source.id, name: source.name, entries: [] };
      data.workspaces.push(workspace);
    } else if (isNew) workspace.name = source.name;
    if (!workspace.description && isText(source.description))
      workspace.description = source.description.slice(
        0,
        WORKSPACE_LIMITS.description,
      );
    // 1 つのディレクトリーを紐づけられるのは 1 か所だけ
    const directories = (
      Array.isArray(source.directories) ? source.directories : []
    )
      .filter(isText)
      .filter((item) => path.isAbsolute(item) && !linked.has(item));
    for (const item of directories) linked.add(item);
    if (directories.length > 0)
      workspace.directories = [
        ...(workspace.directories ?? []),
        ...directories,
      ].slice(0, WORKSPACE_LIMITS.directories);
    count += addEntries(workspace, source.entries);
  }
  const guide = lists.routing?.guide;
  if (!data.guide && isText(guide) && guide.trim())
    data.guide = guide.trim().slice(0, WORKSPACE_LIMITS.guide);
  if (isNew && data.workspaces.some(({ id }) => id === lists.activeWorkspaceId))
    data.active = lists.activeWorkspaceId;
  return count;
}

function authorOf({
  kind,
  session,
  client,
}: ZattoThread["comments"][number]["author"]): Author {
  if (kind === "user") return { kind };
  return {
    kind: "agent",
    ...(isText(session) ? { session } : {}),
    ...(client === "claude" || client === "codex" ? { client } : {}),
  };
}

/** zatto の id は - で始まることがあり、コマンドの引数に使えない。同じ id からは、いつも同じものを作る。 */
const threadId = (id: string) =>
  createHash("sha256").update(`zatto:${id}`).digest("hex").slice(0, 16);

async function convertThread(
  thread: ZattoThread,
  file: string,
  directory: string,
): Promise<{ thread: ImportedThread; lostImages: number }> {
  let lostImages = 0;
  const comments: ImportedThread["comments"] = [];
  for (const comment of thread.comments) {
    const uploads: Upload[] = [];
    /** zatto での番号から、取り込んだあとの番号。 */
    const numbers = new Map<number, number>();
    for (const [index, image] of (comment.attachments ?? []).entries()) {
      // データを別の場所に写していても、一緒に写した画像を読む
      const bytes = await readFile(
        path.join(directory, "review-attachments", path.basename(image.path)),
      ).catch(() => null);
      if (
        !bytes ||
        !isImage(image.type, bytes) ||
        uploads.length >= COMMENT_LIMITS.images
      ) {
        lostImages += 1;
        continue;
      }
      uploads.push({
        name: image.name,
        type: image.type,
        data: bytes.toString("base64"),
      });
      numbers.set(index + 1, uploads.length);
    }
    comments.push({
      id: comment.id,
      author: authorOf(comment.author),
      body:
        comment.author.kind === "user"
          ? comment.body
          : comment.body.replace(
              /\(attachment:(\d+)\)/g,
              (_whole, number) =>
                `(attachment:${numbers.get(Number(number)) ?? 0})`,
            ),
      createdAt: comment.createdAt,
      uploads,
    });
  }
  return {
    lostImages,
    thread: {
      id: threadId(thread.id),
      path: file,
      anchor: thread.anchor && {
        exact: thread.anchor.exact,
        prefix: thread.anchor.prefix,
        suffix: thread.anchor.suffix,
      },
      ...(thread.detached ? { detached: true } : {}),
      resolved: thread.resolved,
      createdAt: thread.createdAt,
      // zatto で読んだ返事を、未読に戻さない
      seenAt: thread.comments.at(-1)?.createdAt ?? 0,
      comments,
    },
  };
}

/**
 * zatto の一覧とコメントを写す。zatto のファイルは読むだけで、書き換えない。
 * すでにあるものは飛ばすので、何度行っても増えない。
 */
export async function importZatto(
  lists: WorkspaceStore,
  comments: CommentStore,
  directory = zattoDirectory(),
): Promise<ZattoResult> {
  const source = await readLists(directory);
  const threads = await readThreads(directory);

  const files = new Map<string, string>();
  const skipped = new Set<string>();
  for (const workspace of source.workspaces) {
    for (const { id, absPath } of workspace.entries)
      if (documentKind(absPath)) files.set(id, absPath);
      else skipped.add(absPath);
    workspace.entries = workspace.entries.filter(({ id }) => files.has(id));
  }

  const known = new Set((await comments.read()).threads.map(({ id }) => id));
  const converted: ImportedThread[] = [];
  let lostImages = 0;
  let lostThreads = 0;
  for (const thread of threads) {
    if (!isConvertible(thread)) {
      lostThreads += 1;
      continue;
    }
    const file = files.get(thread.entryId);
    if (!file || known.has(threadId(thread.id))) continue;
    const result = await convertThread(
      thread,
      await documentKey(file),
      directory,
    );
    if (!isThread(result.thread)) {
      lostThreads += 1;
      continue;
    }
    converted.push(result.thread);
    lostImages += result.lostImages;
  }

  // コメントを先に写す。途中で失敗しても、やり直せば残りが入る
  const importedThreads = await comments.import(converted);
  let importedFiles = 0;
  await lists.import((data) => {
    importedFiles = mergeLists(data, source);
  });
  return {
    files: importedFiles,
    threads: importedThreads,
    lostThreads,
    lostImages,
    skipped: [...skipped],
  };
}
