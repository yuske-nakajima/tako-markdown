import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CommentStore } from "./comment-store.js";
import { documentKey } from "./document-text.js";
import { listFolder } from "./folder.js";
import { hasPicker, pick } from "./picker.js";
import { searchEntries } from "./search.js";
import {
  type Addition,
  findWorkspace,
  WorkspaceError,
  type WorkspaceStore,
} from "./workspace-store.js";
import {
  type AddResult,
  type ListExchange,
  orderedFavorites,
  type SearchView,
  type WorkspacesView,
} from "./workspaces.js";
import { hasZatto, importZatto } from "./zatto.js";

type Body = Record<string, unknown>;

function text(body: Body, name: string): string {
  const value = body[name];
  if (typeof value !== "string")
    throw new WorkspaceError(`${name} is missing.`);
  return value;
}

function optionalText(body: Body, name: string): string | undefined {
  return body[name] === undefined ? undefined : text(body, name);
}

function texts(value: unknown, name: string): string[] {
  if (Array.isArray(value) && value.every((item) => typeof item === "string"))
    return value;
  throw new WorkspaceError(`${name} has to be a list of strings.`);
}

function summary({ files }: Addition): AddResult {
  const count = (wanted: string) =>
    files.filter(({ status }) => status === wanted).length;
  return {
    added: count("added"),
    existing: count("existing"),
    skipped: files.filter(({ entry }) => !entry).map((file) => file.path),
  };
}

/** 書き出した一覧を読む。zatto が書き出したものも、同じ形なので読める。 */
function readExchange(value: unknown): string[] {
  const list = value as {
    format?: unknown;
    version?: unknown;
    entries?: unknown;
  };
  if (
    (list?.format !== "tako-markdown-list" &&
      list?.format !== "zatto-session") ||
    list.version !== 1 ||
    !Array.isArray(list.entries)
  )
    throw new WorkspaceError("This is not an exported list.", "not-list");
  const files = list.entries.map((entry) => entry?.path);
  if (!files.every((file) => typeof file === "string" && path.isAbsolute(file)))
    throw new WorkspaceError("This is not an exported list.", "not-list");
  return files;
}

/** 画面からの、一覧の操作。 */
export class WorkspaceActions {
  #picking = false;

  constructor(
    private readonly store: WorkspaceStore,
    private readonly comments: CommentStore,
  ) {}

  async view(): Promise<WorkspacesView> {
    const data = await this.store.read();
    const { entries } = findWorkspace(data);
    return {
      active: data.active,
      workspaces: data.workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        count: workspace.entries.length,
        description: workspace.description ?? "",
        directories: workspace.directories ?? [],
      })),
      guide: data.guide ?? "",
      entries: await Promise.all(
        entries.map(async (entry) => ({
          id: entry.id,
          path: entry.path,
          name: path.basename(entry.path),
          title: entry.title,
          key: await documentKey(entry.path),
          favorite: entry.favorite === true,
          missing: !(await stat(entry.path).catch(() => null))?.isFile(),
        })),
      ),
      favorites: orderedFavorites(entries).map(({ id }) => id),
      picker: hasPicker,
      zatto: await hasZatto(),
    };
  }

  async search(workspace: string | null, query: string): Promise<SearchView> {
    const data = await this.store.read();
    return searchEntries(
      findWorkspace(data, workspace ?? undefined).entries,
      query,
    );
  }

  async export(workspace: string | null, sorted: boolean) {
    const data = await this.store.read();
    const { name, entries } = findWorkspace(data, workspace ?? undefined);
    const files = entries.map((entry) => entry.path);
    if (sorted) files.sort();
    const list: ListExchange = {
      format: "tako-markdown-list",
      version: 1,
      entries: files.map((file) => ({ path: file })),
    };
    return { name, list };
  }

  /** @returns 知らない操作なら undefined */
  async run(action: string, body: Body): Promise<object | undefined> {
    const { store } = this;
    const workspace = optionalText(body, "workspace");
    switch (action) {
      case "create":
        await store.select((await store.create(text(body, "name"))).id);
        return {};
      case "select":
        await store.select(text(body, "workspace"));
        return {};
      case "delete":
        await store.remove(text(body, "workspace"));
        return {};
      case "describe": {
        const name = optionalText(body, "name");
        const description = optionalText(body, "description");
        await store.describe(text(body, "workspace"), {
          ...(name === undefined ? {} : { name }),
          ...(description === undefined ? {} : { description }),
          ...(body.directories === undefined
            ? {}
            : { directories: texts(body.directories, "directories") }),
        });
        return {};
      }
      case "guide":
        await store.setGuide(text(body, "guide"));
        return {};
      case "add":
        return this.#add(text(body, "path"), body.recursive, workspace);
      case "pick":
        return this.#pick(
          body.kind === "folder" ? "folder" : "files",
          workspace,
        );
      case "remove":
        await store.removeEntries(texts(body.ids, "ids"), workspace);
        return {};
      case "favorite":
        await store.change(
          [{ id: text(body, "id"), favorite: body.favorite === true }],
          workspace,
        );
        return {};
      case "reorder":
        await store.reorder(
          texts(body.ids, "ids"),
          body.view === "favorites" ? "favorites" : "list",
          workspace,
        );
        return {};
      case "import": {
        const files = readExchange(body.list);
        const target = text(body, "workspace");
        return summary(
          body.replace === true
            ? await store.replace(files, target)
            : await store.add(files, { workspace: target }),
        );
      }
      case "import-zatto":
        return importZatto(store, this.comments);
      default:
        return undefined;
    }
  }

  async #add(
    written: string,
    recursive: unknown,
    workspace: string | undefined,
  ): Promise<AddResult> {
    const trimmed = written.trim();
    const file = trimmed.startsWith("~/")
      ? path.join(os.homedir(), trimmed.slice(2))
      : trimmed;
    if (!path.isAbsolute(file))
      throw new WorkspaceError("The path has to be absolute.", "not-absolute");
    const info = await stat(file).catch(() => null);
    if (!info) throw new WorkspaceError("Nothing is there.", "not-found");
    if (info.isDirectory() && typeof recursive !== "boolean")
      return { folder: path.resolve(file) };
    const files = info.isDirectory()
      ? await listFolder(path.resolve(file), recursive === true)
      : [file];
    if (files.length === 0)
      throw new WorkspaceError("The folder has no documents.", "no-files");
    const target = workspace ?? findWorkspace(await this.store.read()).id;
    const added = await this.store.add(files, { workspace: target });
    if (added.files.every(({ status }) => status === "unsupported"))
      throw new WorkspaceError(
        "Only Markdown and HTML files can be added.",
        "unsupported",
      );
    return summary(added);
  }

  async #pick(
    kind: "files" | "folder",
    workspace: string | undefined,
  ): Promise<AddResult> {
    if (!hasPicker || this.#picking)
      throw new WorkspaceError("The file dialog cannot be opened.", "picker");
    this.#picking = true;
    try {
      const [first, ...rest] = await pick(kind);
      if (first === undefined) return { added: 0, existing: 0, skipped: [] };
      if (kind === "folder") return { folder: path.resolve(first) };
      const target = workspace ?? findWorkspace(await this.store.read()).id;
      return summary(
        await this.store.add([first, ...rest], { workspace: target }),
      );
    } finally {
      this.#picking = false;
    }
  }
}
