import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { keepBackup } from "./backups.js";
import { readTitle } from "./document-text.js";
import { documentKind } from "./documents.js";
import { expandHome } from "./home.js";
import { SharedFile } from "./shared-file.js";
import {
  orderedFavorites,
  WORKSPACE_LIMITS,
  type Workspace,
  type WorkspaceData,
  type WorkspaceEntry,
} from "./workspaces.js";

/** 同じディレクトリーの紐づけを、もう一度提案するまでの時間。 */
const SUGGESTION_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** 操作を断る理由。code があれば、画面はそれで文言を選ぶ。 */
export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly code:
      | "invalid"
      | "last-workspace"
      | "no-files"
      | "not-absolute"
      | "not-found"
      | "not-list"
      | "not-zatto"
      | "no-zatto"
      | "picker"
      | "too-many"
      | "unsupported" = "invalid",
  ) {
    super(message);
  }
}

/** ファイルの行き先を決めた理由。 */
export type RouteReason =
  "directory" | "workingDirectory" | "selected" | "explicit";

export interface AddedFile {
  path: string;
  status: "added" | "existing" | "missing" | "unsupported";
  workspace: string;
  reason: RouteReason;
  /** 一覧にあるもの。前に足していれば、いまは見つからなくても付く。 */
  entry?: WorkspaceEntry;
  /** 同じファイルが入っている、ほかのワークスペース。 */
  alsoIn: string[];
}

export interface Addition {
  data: WorkspaceData;
  files: AddedFile[];
  /** どこにも紐づいていないディレクトリー。提案する時期でなければ空。 */
  suggested: string[];
}

export interface FileChange {
  id: string;
  favorite?: boolean;
  /** 一覧の中の位置。1 から数える。 */
  position?: number;
  /** お気に入りの中の位置。1 から数える。 */
  favoritePosition?: number;
}

const newId = () => randomBytes(8).toString("hex");

const isOptional = (value: unknown, type: string) =>
  value === undefined || typeof value === type;

function isWorkspace(value: unknown): value is Workspace {
  const workspace = value as Partial<Workspace> | null;
  return (
    typeof workspace === "object" &&
    workspace !== null &&
    typeof workspace.id === "string" &&
    typeof workspace.name === "string" &&
    isOptional(workspace.description, "string") &&
    (workspace.directories === undefined ||
      (Array.isArray(workspace.directories) &&
        workspace.directories.every((item) => typeof item === "string"))) &&
    Array.isArray(workspace.entries) &&
    workspace.entries.every(
      (entry) =>
        typeof entry?.id === "string" &&
        typeof entry.path === "string" &&
        typeof entry.title === "string" &&
        typeof entry.addedAt === "number" &&
        isOptional(entry.favorite, "boolean") &&
        isOptional(entry.favoriteRank, "number"),
    )
  );
}

function isWorkspaceData(value: unknown): value is WorkspaceData {
  const data = value as Partial<WorkspaceData> | null;
  return (
    data?.version === 1 &&
    Array.isArray(data.workspaces) &&
    data.workspaces.every(isWorkspace) &&
    data.workspaces.some(({ id }) => id === data.active) &&
    isOptional(data.guide, "string") &&
    isOptional(data.suggested, "object")
  );
}

function limited(value: string, limit: number, name: string): string {
  const text = value.trim();
  if (text.length > limit)
    throw new WorkspaceError(`${name} can have at most ${limit} characters.`);
  return text;
}

function workspaceName(value: string): string {
  const name = limited(value, WORKSPACE_LIMITS.name, "A workspace name");
  if (!name) throw new WorkspaceError("A workspace needs a name.");
  return name;
}

/** シンボリックリンクを解いた場所。ないファイルは、ある親まで解いてから名前を足す。 */
async function canonical(file: string): Promise<string> {
  const resolved = path.resolve(file);
  try {
    return await realpath(resolved);
  } catch {
    const parent = path.dirname(resolved);
    return parent === resolved
      ? resolved
      : path.join(await canonical(parent), path.basename(resolved));
  }
}

function isInside(directory: string, file: string): boolean {
  const relative = path.relative(directory, file);
  return (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** 最も深いディレクトリーを紐づけたワークスペース。 */
function linkedTo(data: WorkspaceData, file: string): Workspace | undefined {
  let found: { workspace: Workspace; depth: number } | undefined;
  for (const workspace of data.workspaces)
    for (const directory of workspace.directories ?? [])
      if (
        isInside(directory, file) &&
        directory.length > (found?.depth ?? Number.NEGATIVE_INFINITY)
      )
        found = { workspace, depth: directory.length };
  return found?.workspace;
}

export function findWorkspace(data: WorkspaceData, id?: string): Workspace {
  const wanted = id ?? data.active;
  const workspace = data.workspaces.find((item) => item.id === wanted);
  if (!workspace) throw new WorkspaceError("Workspace not found.");
  return workspace;
}

/** 並べ替えの間にほかから足されたものを失わないよう、ids にないものは後ろに残す。 */
function arranged(
  entries: readonly WorkspaceEntry[],
  ids: readonly string[],
): WorkspaceEntry[] {
  const rank = new Map(ids.map((id, index) => [id, index]));
  const rankOf = ({ id }: WorkspaceEntry) => rank.get(id) ?? ids.length;
  return [...entries].sort((a, b) => rankOf(a) - rankOf(b));
}

function rankFavorites(entries: readonly WorkspaceEntry[]): void {
  for (const [index, entry] of entries.entries()) entry.favoriteRank = index;
}

function setFavorite(
  workspace: Workspace,
  entry: WorkspaceEntry,
  favorite: boolean,
): void {
  if ((entry.favorite === true) === favorite) return;
  if (favorite) {
    const others = orderedFavorites(workspace.entries);
    entry.favorite = true;
    rankFavorites([...others, entry]);
  } else {
    delete entry.favorite;
    delete entry.favoriteRank;
  }
}

/** position 番目に動かす。後ろを超えたら最後にする。 */
function moved<T>(items: readonly T[], item: T, position: number): T[] {
  const rest = items.filter((other) => other !== item);
  rest.splice(position - 1, 0, item);
  return rest;
}

/** 一覧を、サーバーと MCP の別々のプロセスから読み書きする。 */
export class WorkspaceStore {
  readonly #shared: SharedFile<WorkspaceData>;
  readonly #backups: string;

  constructor(directory: string) {
    this.#shared = new SharedFile<WorkspaceData>(
      path.join(directory, "workspaces.json"),
      () => ({
        version: 1,
        active: "default",
        workspaces: [{ id: "default", name: "Default", entries: [] }],
      }),
      isWorkspaceData,
    );
    this.#backups = path.join(directory, "backups");
  }

  watch(listener: () => void): () => void {
    return this.#shared.watch(listener);
  }

  read(): Promise<WorkspaceData> {
    return this.#shared.read();
  }

  create(name: string): Promise<Workspace> {
    const workspace: Workspace = {
      id: newId(),
      name: workspaceName(name),
      entries: [],
    };
    return this.#update((data) => {
      data.workspaces.push(workspace);
      return structuredClone(workspace);
    });
  }

  select(id: string): Promise<void> {
    return this.#update((data) => {
      data.active = findWorkspace(data, id).id;
    });
  }

  remove(id: string): Promise<void> {
    return this.#update((data) => {
      const removed = findWorkspace(data, id);
      const rest = data.workspaces.filter((item) => item !== removed);
      const [first] = rest;
      if (!first)
        throw new WorkspaceError(
          "At least one workspace has to remain.",
          "last-workspace",
        );
      data.workspaces = rest;
      if (data.active === id) data.active = first.id;
    });
  }

  /**
   * ワークスペースの名前、説明、紐づけを変える。省いた項目は変えない。
   * 1 つのディレクトリーを紐づけられるのは 1 か所だけなので、ほかからは外す。
   */
  async describe(
    id: string,
    change: {
      name?: string;
      description?: string;
      directories?: string[];
      addDirectories?: string[];
      removeDirectories?: string[];
    },
  ): Promise<Workspace> {
    const name =
      change.name === undefined ? undefined : workspaceName(change.name);
    const description =
      change.description === undefined
        ? undefined
        : limited(
            change.description,
            WORKSPACE_LIMITS.description,
            "A description",
          );
    const [replaced, added = [], removed = []] = await Promise.all(
      [change.directories, change.addDirectories, change.removeDirectories].map(
        (list) => list && canonicalDirectories(list),
      ),
    );
    // 紐づけたあとにリンクの先が変わっても外せるよう、書かれたままの場所も外す
    const unlinked = new Set([
      ...removed,
      ...(change.removeDirectories ?? []).map((item) =>
        path.resolve(expandHome(item)),
      ),
    ]);
    return this.#update((data) => {
      const workspace = findWorkspace(data, id);
      if (name !== undefined) workspace.name = name;
      if (description) workspace.description = description;
      else if (description === "") delete workspace.description;
      const directories = [
        ...new Set([...(replaced ?? workspace.directories ?? []), ...added]),
      ].filter((directory) => !unlinked.has(directory));
      if (directories.length > WORKSPACE_LIMITS.directories)
        throw new WorkspaceError(
          `Link at most ${WORKSPACE_LIMITS.directories} directories to a workspace.`,
        );
      for (const item of data.workspaces) {
        const linked =
          item === workspace
            ? directories
            : (item.directories ?? []).filter(
                (directory) => !directories.includes(directory),
              );
        if (linked.length > 0) item.directories = linked;
        else delete item.directories;
      }
      return structuredClone(workspace);
    });
  }

  setGuide(guide: string): Promise<void> {
    const text = limited(guide, WORKSPACE_LIMITS.guide, "The guide");
    return this.#update((data) => {
      if (text) data.guide = text;
      else delete data.guide;
    });
  }

  /**
   * ファイルを一覧の後ろに足す。すでにあるものは、そのまま残す。
   * @param to workspace を省くと、紐づけたディレクトリー、作業ディレクトリー、選んでいるものの順に行き先を決める。
   * limit は 1 度に足せる数。書き出した一覧を読むときは、書き出しに上限がないので null にする
   */
  async add(
    files: string[],
    to: {
      workspace?: string;
      workingDirectory?: string;
      limit?: null;
    } = {},
  ): Promise<Addition> {
    const requested = [...new Set(files.map((file) => path.resolve(file)))];
    if (to.limit !== null && requested.length > WORKSPACE_LIMITS.added)
      throw new WorkspaceError(
        `Add at most ${WORKSPACE_LIMITS.added} files at once.`,
        "too-many",
      );
    const found: Array<{
      file: string;
      real: string;
      status: "found" | "missing" | "unsupported";
      title: string;
    }> = [];
    for (const file of requested) {
      const status = !documentKind(file)
        ? "unsupported"
        : (await stat(file).catch(() => null))?.isFile()
          ? "found"
          : "missing";
      found.push({
        file,
        real: await canonical(file),
        status,
        title: status === "found" ? await readTitle(file) : "",
      });
    }
    const working =
      to.workingDirectory === undefined
        ? undefined
        : await canonical(to.workingDirectory);
    return this.#update((data) => {
      const now = Date.now();
      const fallback = working ? linkedTo(data, working) : undefined;
      const known = new Map(
        data.workspaces.map((workspace) => [
          workspace,
          new Map(workspace.entries.map((entry) => [entry.path, entry])),
        ]),
      );
      const results = found.map(({ file, real, status, title }): AddedFile => {
        const linked = linkedTo(data, real);
        const [workspace, reason] = (
          to.workspace !== undefined
            ? [findWorkspace(data, to.workspace), "explicit"]
            : linked
              ? [linked, "directory"]
              : fallback
                ? [fallback, "workingDirectory"]
                : [findWorkspace(data), "selected"]
        ) as [Workspace, RouteReason];
        const result = {
          path: file,
          workspace: workspace.id,
          reason,
          alsoIn: data.workspaces
            .filter(
              (other) => other !== workspace && known.get(other)?.has(file),
            )
            .map(({ id }) => id),
        };
        const existing = known.get(workspace)?.get(file);
        if (status !== "found")
          return {
            ...result,
            status,
            ...(existing ? { entry: existing } : {}),
          };
        if (existing) return { ...result, status: "existing", entry: existing };
        const entry = { id: newId(), path: file, title, addedAt: now };
        workspace.entries.push(entry);
        known.get(workspace)?.set(file, entry);
        return { ...result, status: "added", entry };
      });
      const suggested = suggestLinks(data, results, to.workingDirectory, now);
      return structuredClone({ data, files: results, suggested });
    });
  }

  /** @returns 外したファイル */
  removeEntries(ids: string[], workspace?: string): Promise<WorkspaceEntry[]> {
    return this.#update((data) => {
      const target = findWorkspace(data, workspace);
      const removed = target.entries.filter(({ id }) => ids.includes(id));
      target.entries = target.entries.filter(({ id }) => !ids.includes(id));
      return removed;
    });
  }

  /** 一覧かお気に入りを、ids の順に並べ替える。 */
  reorder(
    ids: string[],
    view: "list" | "favorites",
    workspace?: string,
  ): Promise<void> {
    return this.#update((data) => {
      const target = findWorkspace(data, workspace);
      if (view === "list") target.entries = arranged(target.entries, ids);
      else rankFavorites(arranged(orderedFavorites(target.entries), ids));
    });
  }

  /** お気に入りと位置を、渡した順にまとめて変える。 */
  change(changes: FileChange[], workspace?: string): Promise<Workspace> {
    return this.#update((data) => {
      const target = findWorkspace(data, workspace);
      for (const change of changes) {
        const entry = target.entries.find(({ id }) => id === change.id);
        if (!entry) continue;
        if (change.favorite !== undefined)
          setFavorite(target, entry, change.favorite);
        if (change.position !== undefined)
          target.entries = moved(target.entries, entry, change.position);
        if (change.favoritePosition !== undefined) {
          if (!entry.favorite)
            throw new WorkspaceError(
              `favoritePosition needs a favorite: ${entry.path}`,
            );
          rankFavorites(
            moved(
              orderedFavorites(target.entries),
              entry,
              change.favoritePosition,
            ),
          );
        }
      }
      return structuredClone(target);
    });
  }

  /** 選んでいるワークスペースの一覧を、files だけにする。すでにあるものは、お気に入りも残す。 */
  async replace(files: string[], workspace: string): Promise<Addition> {
    const before = findWorkspace(await this.read(), workspace).entries;
    const added = await this.add(files, { workspace, limit: null });
    const kept = added.files.flatMap(({ entry }) => (entry ? [entry.id] : []));
    if (kept.length === 0)
      throw new WorkspaceError("None of the files can be opened.", "no-files");
    const removed = before
      .map(({ id }) => id)
      .filter((id) => !kept.includes(id));
    await this.#update((data) => {
      const target = findWorkspace(data, workspace);
      target.entries = arranged(
        target.entries.filter(({ id }) => !removed.includes(id)),
        kept,
      );
    });
    return added;
  }

  /** ファイルの題名が変わったことを、入っているすべての一覧に写す。 */
  async refreshTitle(file: string): Promise<void> {
    const isListed = (data: WorkspaceData) =>
      data.workspaces.some(({ entries }) =>
        entries.some((entry) => entry.path === file),
      );
    if (!isListed(await this.read())) return;
    const title = await readTitle(file);
    // 題名は中身から読み直せるので、控えを使わない
    await this.#shared.update((data) => {
      for (const { entries } of data.workspaces)
        for (const entry of entries)
          if (entry.path === file) entry.title = title;
    });
  }

  /** ほかの場所から持ってきたワークスペースを足す。 */
  import(change: (data: WorkspaceData) => void): Promise<void> {
    return this.#update(change);
  }

  #update<R>(change: (data: WorkspaceData) => R): Promise<R> {
    return this.#shared.update(change, (previous) =>
      previous === null
        ? Promise.resolve()
        : keepBackup(this.#backups, "workspaces", previous),
    );
  }
}

async function canonicalDirectories(directories: string[]): Promise<string[]> {
  const expanded = directories.map(expandHome);
  if (!expanded.every((directory) => path.isAbsolute(directory)))
    throw new WorkspaceError(
      "Directories need absolute paths.",
      "not-absolute",
    );
  return Promise.all(expanded.map(canonical));
}

/** 行き先を決められなかったディレクトリーのうち、提案する時期のもの。提案したことを data に残す。 */
function suggestLinks(
  data: WorkspaceData,
  files: AddedFile[],
  workingDirectory: string | undefined,
  now: number,
): string[] {
  const recent = Object.entries(data.suggested ?? {}).filter(
    ([, at]) => at <= now && now - at < SUGGESTION_INTERVAL_MS,
  );
  const known = new Set(recent.map(([directory]) => directory));
  const due = [
    ...new Set(
      files
        .filter(({ reason, entry }) => reason === "selected" && entry)
        .map((file) => workingDirectory ?? path.dirname(file.path)),
    ),
  ].filter((directory) => !known.has(directory));
  if (due.length === 0) return [];
  data.suggested = Object.fromEntries([
    ...recent,
    ...due.map((directory) => [directory, now] as const),
  ]);
  return due;
}
