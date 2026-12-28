import type { CommentedFile } from "../../comments.js";
import type { PaneLayout } from "../../messages.js";
import {
  type AddResult,
  type ListedEntry,
  SEARCH_LIMITS,
  type SearchFile,
  type SearchView,
  WORKSPACE_LIMITS,
  type WorkspacesView,
  type ZattoResult,
} from "../../workspaces.js";
import { copyText } from "../copy.js";
import { messages } from "../language.js";
import { ask, field } from "./dialog.js";
import { button, element, icon } from "./dom.js";
import { buildFolders, type Folder, filesIn } from "./folder-tree.js";
import { menuButton } from "./menu.js";
import { reasonOf, request } from "./request.js";
import { drawResults } from "./search-results.js";

type View = PaneLayout["view"];

const VIEWS: View[] = ["list", "folders", "favorites"];
const TYPING_MS = 250;

export interface FilesHost {
  openFile(path: string): void;
  openResult(path: string, query: string, lines: number[]): void;
  /** 書き出した一覧を、新しいタブで受け取る。 */
  download(url: string): void;
  notice(text: string): void;
  onView(view: View): void;
  /** すべてのファイルの検索の文字が変わったとき。 */
  onQuery(query: string): void;
}

/** ワークスペースのファイルを、一覧、フォルダー、お気に入りで見せる欄。 */
export class FilesPanel {
  #data: WorkspacesView | null = null;
  #view: View = "list";
  /** 出している文書の場所。 */
  #current: string | null = null;
  #comments = new Map<string, CommentedFile>();
  readonly #closed = new Set<string>();
  /** まとめて外すために選んだファイル。選んでいないときは null。 */
  #chosen: Set<string> | null = null;
  /** Tab で入る行。 */
  #tabStop: string | null = null;
  #dragged: string | null = null;
  #latest = 0;
  #typing: ReturnType<typeof setTimeout> | undefined;
  /** 出している結果の、検索の文字。 */
  #searched = "";

  readonly #host: FilesHost;
  readonly #select = element("select");
  readonly #tabs = new Map<View, HTMLButtonElement>();
  readonly #search = element("input");
  readonly #unlisted = element("div", { className: "unlisted", hidden: true });
  readonly #list = element("div", { className: "rows" });
  readonly #results = element("div", { className: "results", hidden: true });
  readonly #choosing = element("div", { className: "choosing", hidden: true });

  constructor(root: HTMLElement, host: FilesHost) {
    this.#host = host;
    root.setAttribute("aria-label", messages.files);
    this.#select.setAttribute("aria-label", messages.workspace);
    this.#select.addEventListener("change", () => {
      this.#chosen = null;
      void this.#run("select", { workspace: this.#select.value });
    });
    const tabs = element("div", { className: "tabs" });
    tabs.setAttribute("role", "group");
    for (const view of VIEWS) {
      const tab = button(messages.views[view], () => {
        this.setView(view);
        host.onView(view);
      });
      this.#tabs.set(view, tab);
      tabs.append(tab);
    }
    this.#search.type = "search";
    this.#search.placeholder = messages.searchFiles;
    this.#search.maxLength = SEARCH_LIMITS.query;
    this.#search.setAttribute("aria-label", messages.searchFiles);
    this.#search.addEventListener("input", () => {
      clearTimeout(this.#typing);
      this.#typing = setTimeout(() => {
        host.onQuery(this.#search.value);
        void this.#runSearch();
      }, TYPING_MS);
    });
    root.append(
      element(
        "div",
        { className: "bar" },
        this.#select,
        button("＋", () => void this.#addFiles(), { name: messages.addFiles }),
        menuButton(messages.workspaceMenu, () => this.#workspaceMenu()),
      ),
      tabs,
      this.#search,
      this.#unlisted,
      this.#list,
      this.#results,
      this.#choosing,
    );
    this.#list.addEventListener("keydown", (event) => this.#onKey(event));
    this.#list.addEventListener("focusin", (event) => {
      const row = (event.target as Element).closest<HTMLElement>("[data-key]");
      if (row) this.#setTabStop(row.dataset.key ?? null);
    });
    root.addEventListener("keydown", (event) => this.#moveInResults(event));
  }

  setView(view: View): void {
    this.#view = view;
    this.#chosen = null;
    for (const [name, tab] of this.#tabs)
      tab.setAttribute("aria-pressed", String(name === view));
    this.#draw();
  }

  /** 検索の文字を入れて、探す。 */
  setQuery(query: string): void {
    clearTimeout(this.#typing);
    this.#search.value = query;
    if (query === this.#searched) return;
    void this.#runSearch();
  }

  setCurrent(path: string | null): void {
    if (this.#current === path) return;
    this.#current = path;
    this.#draw();
  }

  setComments(files: CommentedFile[]): void {
    this.#comments = new Map(files.map((file) => [file.path, file]));
    this.#draw();
  }

  /** 出しているワークスペースにあるファイルか。 */
  has(path: string): boolean {
    return this.#data?.entries.some((entry) => entry.path === path) ?? false;
  }

  get isEmpty(): boolean {
    return !this.#data?.entries.length;
  }

  async refresh(): Promise<void> {
    this.#latest += 1;
    const current = this.#latest;
    const data = await request<WorkspacesView>("/workspaces");
    if (current !== this.#latest) return;
    if (this.#data && this.#data.active !== data.active) {
      this.#chosen = null;
      this.#clearSearch();
    }
    if (JSON.stringify(data) === JSON.stringify(this.#data)) return;
    this.#data = data;
    this.#draw();
  }

  /** 一覧を変えて、読み直す。 */
  async #run<T = object>(
    action: string,
    body: Record<string, unknown>,
  ): Promise<T | null> {
    try {
      const workspace = this.#data?.active;
      return await request<T>(`/workspaces/${action}`, { workspace, ...body });
    } catch (error) {
      this.#host.notice(reasonOf(error));
      return null;
    } finally {
      await this.refresh().catch((error) => this.#host.notice(reasonOf(error)));
    }
  }

  #favorites(data: WorkspacesView): ListedEntry[] {
    const byId = new Map(data.entries.map((entry) => [entry.id, entry]));
    return data.favorites.flatMap((id) => byId.get(id) ?? []);
  }

  /** いまの順に並べた、出しているファイル。 */
  #shown(): ListedEntry[] {
    if (!this.#data) return [];
    return this.#view === "favorites"
      ? this.#favorites(this.#data)
      : this.#data.entries;
  }

  #draw(): void {
    const data = this.#data;
    if (!data) return;
    this.#select.replaceChildren(
      ...data.workspaces.map(
        ({ id, name, count }) => new Option(`${name} (${count})`, id),
      ),
    );
    this.#select.value = data.active;
    this.#select.title =
      data.workspaces.find(({ id }) => id === data.active)?.description ?? "";
    this.#drawUnlisted(data);

    const focused = this.#list.contains(document.activeElement)
      ? this.#rowOf(document.activeElement)
      : null;
    const before = this.#keys();
    const rows =
      this.#view === "folders"
        ? this.#drawFolders(buildFolders(data.entries), 0)
        : this.#shown().map((entry) => this.#drawEntry(entry, 0));
    this.#list.replaceChildren(
      ...(rows.length > 0
        ? rows
        : [
            element(
              "p",
              { className: "hint" },
              this.#view === "favorites"
                ? messages.noFavorites
                : messages.noFiles,
            ),
          ]),
    );
    const keys = this.#keys();
    if (this.#tabStop === null || !keys.includes(this.#tabStop)) {
      const selected = data.entries.find(({ path }) => path === this.#current);
      const next = keys[before.indexOf(this.#tabStop ?? "")];
      this.#tabStop =
        next ??
        (selected && keys.includes(selected.id) ? selected.id : keys[0]) ??
        null;
    }
    this.#setTabStop(this.#tabStop);
    // 描き直しで消えた行の代わりに、同じところにある行へ移す
    if (focused) this.#focusRow(this.#tabStop);
    this.#drawChoosing();
  }

  #drawUnlisted(data: WorkspacesView): void {
    const path = this.#current;
    const isListed = data.entries.some((entry) => entry.path === path);
    this.#unlisted.hidden = path === null || isListed;
    if (path === null || isListed) return;
    this.#unlisted.replaceChildren(
      element("span", { title: path }, path.split(/[\\/]/).at(-1) ?? path),
      button(messages.addToList, () => void this.#run("add", { path })),
    );
  }

  #drawEntry(entry: ListedEntry, depth: number): HTMLElement {
    const open = button("", () => this.#onOpen(entry), { className: "open" });
    open.title = entry.path;
    const comments = this.#comments.get(entry.key);
    open.append(
      element("strong", {}, entry.title),
      element(
        "small",
        {},
        entry.title === entry.name ? null : element("span", {}, entry.name),
        entry.missing && element("span", { className: "gone" }, messages.gone),
        comments !== undefined &&
          comments.open > 0 &&
          element(
            "span",
            { title: messages.openComments },
            `💬 ${comments.open}`,
          ),
        comments !== undefined &&
          comments.unread > 0 &&
          element("span", { className: "unread" }, messages.unread),
        comments?.reviewing === true && element("span", {}, messages.inReview),
      ),
    );
    if (entry.path === this.#current) open.setAttribute("aria-current", "true");
    const star = button(
      icon("star"),
      () =>
        void this.#run("favorite", { id: entry.id, favorite: !entry.favorite }),
      { className: "star", name: messages.favorite },
    );
    star.setAttribute("aria-pressed", String(entry.favorite));
    const row = element(
      "div",
      { className: "row" },
      this.#drawCheck(entry.title, [entry.id]),
      open,
      star,
      menuButton(messages.fileMenu(entry.title), () => this.#fileMenu(entry)),
    );
    row.dataset.key = entry.id;
    row.style.setProperty("--depth", String(depth));
    if (this.#view !== "folders" && !this.#chosen) this.#makeDraggable(row);
    return row;
  }

  #drawFolders(folder: Folder<ListedEntry> | null, depth: number): Node[] {
    if (!folder) return [];
    const isOpen = !this.#closed.has(folder.path);
    const files = filesIn(folder);
    const open = button("", () => this.#toggleFolder(folder.path), {
      className: "open folder",
    });
    open.title = folder.path;
    open.setAttribute("aria-expanded", String(isOpen));
    open.append(
      element("strong", {}, `${isOpen ? "▾" : "▸"} ${folder.name}`),
      element("small", {}, String(files.length)),
    );
    const ids = files.map(({ id }) => id);
    const row = element(
      "div",
      { className: "row" },
      this.#drawCheck(folder.name, ids),
      open,
      menuButton(messages.fileMenu(folder.name), () => [
        {
          label: messages.copyPath,
          onSelect: () => void this.#copyPath(folder.path),
        },
        {
          label: messages.removeFolder,
          onSelect: () => void this.#removeMany(ids),
        },
      ]),
    );
    row.dataset.key = `folder:${folder.path}`;
    row.style.setProperty("--depth", String(depth));
    return isOpen
      ? [
          row,
          ...folder.folders.flatMap((child) =>
            this.#drawFolders(child, depth + 1),
          ),
          ...folder.files.map((entry) => this.#drawEntry(entry, depth + 1)),
        ]
      : [row];
  }

  /** まとめて外すときに出す、選ぶための印。 */
  #drawCheck(label: string, ids: string[]): HTMLInputElement | null {
    const chosen = this.#chosen;
    if (!chosen) return null;
    const check = element("input");
    check.type = "checkbox";
    check.setAttribute("aria-label", label);
    const count = ids.filter((id) => chosen.has(id)).length;
    check.checked = count === ids.length;
    check.indeterminate = count > 0 && count < ids.length;
    check.addEventListener("change", () => this.#choose(ids, check.checked));
    return check;
  }

  #choose(ids: string[], choose: boolean): void {
    for (const id of ids)
      if (choose) this.#chosen?.add(id);
      else this.#chosen?.delete(id);
    this.#draw();
  }

  #drawChoosing(): void {
    const chosen = this.#chosen;
    this.#choosing.hidden = !chosen;
    if (!chosen) return;
    const ids = this.#shown().map(({ id }) => id);
    // ほかから外されたものを、選んだままにしない
    for (const id of chosen) if (!ids.includes(id)) chosen.delete(id);
    const isAll = chosen.size === ids.length;
    const remove = button(
      messages.removeChosen(chosen.size),
      () => void this.#removeMany([...chosen]),
      { className: "danger" },
    );
    remove.disabled = chosen.size === 0;
    this.#choosing.replaceChildren(
      button(isAll ? messages.chooseNone : messages.chooseAll, () =>
        this.#choose(ids, !isAll),
      ),
      remove,
      button(messages.cancel, () => {
        this.#chosen = null;
        this.#draw();
      }),
    );
  }

  #onOpen(entry: ListedEntry): void {
    if (this.#chosen) this.#choose([entry.id], !this.#chosen.has(entry.id));
    else this.#host.openFile(entry.path);
  }

  #toggleFolder(path: string): void {
    if (!this.#closed.delete(path)) this.#closed.add(path);
    this.#draw();
  }

  #fileMenu(entry: ListedEntry) {
    const ids = this.#shown().map(({ id }) => id);
    const at = ids.indexOf(entry.id);
    return [
      {
        label: messages.copyPath,
        onSelect: () => void this.#copyPath(entry.path),
      },
      ...(this.#view === "folders"
        ? []
        : [
            {
              label: messages.moveUp,
              disabled: at <= 0,
              onSelect: () => this.#move(entry.id, at - 1),
            },
            {
              label: messages.moveDown,
              disabled: at === ids.length - 1,
              onSelect: () => this.#move(entry.id, at + 1),
            },
          ]),
      {
        label: messages.removeFromList,
        onSelect: () => void this.#run("remove", { ids: [entry.id] }),
      },
    ];
  }

  async #copyPath(path: string): Promise<void> {
    this.#host.notice(
      (await copyText(path)) ? messages.pathCopied : messages.copyFailed,
    );
  }

  async #removeMany(ids: string[]): Promise<void> {
    const answer = await ask(
      messages.removeTitle(ids.length),
      [messages.removeHint],
      [{ value: "remove", label: messages.removeFromList, kind: "danger" }],
    );
    if (answer === null) return;
    this.#chosen = null;
    await this.#run("remove", { ids });
  }

  /** 並びの中の position 番目へ動かす。0 から数える。 */
  #move(id: string, position: number): void {
    const data = this.#data;
    if (!data) return;
    const ids = this.#shown().map((entry) => entry.id);
    const from = ids.indexOf(id);
    if (from < 0 || position < 0 || position >= ids.length || position === from)
      return;
    ids.splice(from, 1);
    ids.splice(position, 0, id);
    // 返事を待つ間も、動かしたあとの並びを見せる
    if (this.#view === "favorites") this.#data = { ...data, favorites: ids };
    else {
      const rank = new Map(ids.map((item, index) => [item, index]));
      const entries = data.entries.toSorted(
        (a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0),
      );
      this.#data = { ...data, entries };
    }
    this.#draw();
    void this.#run("reorder", { ids, view: this.#view });
  }

  #makeDraggable(row: HTMLElement): void {
    row.draggable = true;
    const id = row.dataset.key as string;
    /** 行の上半分なら前、下半分なら後ろに入れる。 */
    const isAfter = (event: DragEvent) => {
      const { top, height } = row.getBoundingClientRect();
      return event.clientY > top + height / 2;
    };
    row.addEventListener("dragstart", (event) => {
      this.#dragged = id;
      event.dataTransfer?.setData("text/plain", id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      row.classList.add("dragged");
    });
    row.addEventListener("dragend", () => {
      this.#dragged = null;
      row.classList.remove("dragged");
    });
    row.addEventListener("dragover", (event) => {
      if (this.#dragged === null || this.#dragged === id) return;
      event.preventDefault();
      row.dataset.drop = isAfter(event) ? "after" : "before";
    });
    row.addEventListener("dragleave", () => delete row.dataset.drop);
    row.addEventListener("drop", (event) => {
      delete row.dataset.drop;
      const dragged = this.#dragged;
      if (dragged === null || dragged === id) return;
      event.preventDefault();
      const rest = this.#shown()
        .map((entry) => entry.id)
        .filter((item) => item !== dragged);
      this.#move(dragged, rest.indexOf(id) + (isAfter(event) ? 1 : 0));
    });
  }

  #rows(): HTMLElement[] {
    return [...this.#list.querySelectorAll<HTMLElement>("[data-key]")];
  }

  #keys(): string[] {
    return this.#rows().map((row) => row.dataset.key ?? "");
  }

  #rowOf(target: EventTarget | null): string | null {
    const row = (target as Element | null)?.closest<HTMLElement>("[data-key]");
    return row?.dataset.key ?? null;
  }

  #focusRow(key: string | null): void {
    this.#rows()
      .find((row) => row.dataset.key === key)
      ?.querySelector<HTMLElement>(".open")
      ?.focus();
  }

  /** Tab で入る行を 1 つにする。ほかの行へは、上下の矢印で移る。 */
  #setTabStop(key: string | null): void {
    this.#tabStop = key;
    for (const row of this.#rows())
      for (const item of row.querySelectorAll<HTMLElement>("button, input"))
        item.tabIndex = row.dataset.key === key ? 0 : -1;
  }

  #onKey(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    const key = this.#rowOf(target);
    if (key === null || !target.classList.contains("open")) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    const keys = this.#keys();
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined && event.altKey) {
      if (this.#view === "folders") return;
      this.#move(key, keys.indexOf(key) + step);
    } else if (event.altKey) return;
    else if (step !== undefined)
      this.#focusRow(keys[keys.indexOf(key) + step] ?? key);
    else if (event.key === "Home") this.#focusRow(keys[0] ?? null);
    else if (event.key === "End") this.#focusRow(keys.at(-1) ?? null);
    else {
      const expanded = target.getAttribute("aria-expanded");
      const isToggled =
        (event.key === "ArrowRight" && expanded === "false") ||
        (event.key === "ArrowLeft" && expanded === "true");
      if (!isToggled) return;
      target.click();
    }
    event.preventDefault();
  }

  async #runSearch(): Promise<void> {
    const query = this.#search.value;
    this.#searched = query;
    const isSearching = query.trim() !== "";
    this.#list.hidden = isSearching;
    this.#results.hidden = !isSearching;
    if (!isSearching) {
      this.#results.replaceChildren();
      return;
    }
    const parameters = new URLSearchParams({
      query,
      workspace: this.#data?.active ?? "",
    });
    try {
      const view = await request<SearchView>(`/search?${parameters}`);
      if (query !== this.#search.value) return;
      this.#results.replaceChildren(
        ...drawResults(view, (file: SearchFile, lines) => {
          if (lines) this.#host.openResult(file.path, query, lines);
          else this.#host.openFile(file.path);
        }),
      );
    } catch (error) {
      this.#host.notice(reasonOf(error));
    }
  }

  #clearSearch(): void {
    this.setQuery("");
    this.#host.onQuery("");
  }

  /** 検索の欄と結果の間を、上下の矢印で移る。Escape で検索をやめる。 */
  #moveInResults(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    if (target !== this.#search && !this.#results.contains(target)) return;
    if (event.isComposing) return;
    if (event.key === "Escape") {
      this.#clearSearch();
      this.#search.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = [
        this.#search,
        ...this.#results.querySelectorAll<HTMLElement>("button"),
      ];
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[items.indexOf(target) + step]?.focus();
    } else return;
    event.preventDefault();
  }

  #workspaceMenu() {
    const data = this.#data;
    if (!data) return [];
    const isEmpty = this.#shown().length === 0;
    return [
      {
        label: messages.newWorkspace,
        onSelect: () => void this.#createWorkspace(),
      },
      {
        label: messages.editWorkspace,
        onSelect: () => void this.#editWorkspace(),
      },
      {
        label: messages.deleteWorkspace,
        disabled: data.workspaces.length === 1,
        onSelect: () => void this.#deleteWorkspace(),
      },
      {
        label: messages.chooseFiles,
        disabled: isEmpty,
        onSelect: () => {
          this.#clearSearch();
          this.#chosen = new Set();
          this.#draw();
        },
      },
      { label: messages.importList, onSelect: () => void this.#importList() },
      ...(data.zatto
        ? [
            {
              label: messages.importZatto,
              onSelect: () => void this.#importZatto(),
            },
          ]
        : []),
      {
        label: messages.exportList,
        disabled: data.entries.length === 0,
        onSelect: () => void this.#exportList(),
      },
    ];
  }

  async #createWorkspace(): Promise<void> {
    const name = element("input");
    name.required = true;
    name.maxLength = WORKSPACE_LIMITS.name;
    const answer = await ask(
      messages.newWorkspace,
      [field(messages.workspaceName, name)],
      [{ value: "create", label: messages.create, kind: "primary" }],
    );
    if (answer) await this.#run("create", { name: name.value });
  }

  async #editWorkspace(): Promise<void> {
    const data = this.#data;
    const workspace = data?.workspaces.find(({ id }) => id === data.active);
    if (!data || !workspace) return;
    const name = element("input");
    name.required = true;
    name.maxLength = WORKSPACE_LIMITS.name;
    name.value = workspace.name;
    const description = element("textarea");
    description.maxLength = WORKSPACE_LIMITS.description;
    description.value = workspace.description;
    const directories = element("textarea");
    directories.value = workspace.directories.join("\n");
    const guide = element("textarea");
    guide.maxLength = WORKSPACE_LIMITS.guide;
    guide.value = data.guide;
    // 断られたときは、書いたものを残して開き直す
    for (;;) {
      const answer = await ask(
        messages.editWorkspace,
        [
          field(messages.workspaceName, name),
          field(messages.description, description, messages.descriptionHint),
          field(messages.directories, directories, messages.directoriesHint),
          field(messages.guide, guide, messages.guideHint),
        ],
        [{ value: "save", label: messages.save, kind: "primary" }],
      );
      if (!answer) return;
      const saved = await this.#run("describe", {
        workspace: workspace.id,
        name: name.value,
        description: description.value,
        directories: directories.value
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      });
      if (
        saved &&
        (guide.value === data.guide ||
          (await this.#run("guide", { guide: guide.value })))
      )
        return;
    }
  }

  async #deleteWorkspace(): Promise<void> {
    const data = this.#data;
    const workspace = data?.workspaces.find(({ id }) => id === data.active);
    if (!workspace) return;
    const answer = await ask(
      messages.deleteTitle(workspace.name),
      [messages.removeHint],
      [{ value: "delete", label: messages.deleteWorkspace, kind: "danger" }],
    );
    if (answer) await this.#run("delete", { workspace: workspace.id });
  }

  async #addFiles(): Promise<void> {
    const path = element("input");
    path.placeholder = "~/docs/plan.md";
    path.spellcheck = false;
    const answer = await ask<"files" | "folder" | "add">(
      messages.addFiles,
      [field(messages.path, path, messages.pathHint)],
      [
        // 最初の操作が、Enter で選ばれる
        { value: "add", label: messages.add, kind: "primary" },
        ...(this.#data?.picker
          ? ([
              { value: "files", label: messages.pickFiles },
              { value: "folder", label: messages.pickFolder },
            ] as const)
          : []),
      ],
    );
    if (answer === null) return;
    const result =
      answer === "add"
        ? path.value.trim() &&
          (await this.#run<AddResult>("add", { path: path.value }))
        : await this.#run<AddResult>("pick", { kind: answer });
    if (result) await this.#finishAdding(result);
  }

  async #finishAdding(result: AddResult): Promise<void> {
    if ("folder" in result) {
      const { folder } = result;
      const answer = await ask(
        messages.folderTitle,
        [element("p", { className: "path" }, folder), messages.folderHint],
        [
          { value: "direct", label: messages.folderOnly, kind: "primary" },
          { value: "all", label: messages.folderAll },
        ],
      );
      if (answer === null) return;
      const added = await this.#run<AddResult>("add", {
        path: folder,
        recursive: answer === "all",
      });
      if (added) await this.#finishAdding(added);
      return;
    }
    const { added, existing, skipped } = result;
    if (added + existing + skipped.length > 0)
      this.#host.notice(messages.added(added, existing, skipped));
  }

  async #importList(): Promise<void> {
    const file = element("input");
    file.type = "file";
    file.accept = ".json,application/json";
    file.required = true;
    const answer = await ask(
      messages.importList,
      [field(messages.listFile, file)],
      [
        { value: "merge", label: messages.importMerge, kind: "primary" },
        { value: "replace", label: messages.importReplace },
      ],
    );
    const [chosen] = file.files ?? [];
    if (answer === null || !chosen) return;
    let list: unknown;
    try {
      list = JSON.parse(await chosen.text());
    } catch {
      this.#host.notice(messages.notList);
      return;
    }
    const result = await this.#run<AddResult>("import", {
      list,
      replace: answer === "replace",
    });
    if (result) await this.#finishAdding(result);
  }

  async #importZatto(): Promise<void> {
    const answer = await ask(
      messages.importZatto,
      [messages.importZattoHint],
      [{ value: "import", label: messages.import, kind: "primary" }],
    );
    if (answer === null) return;
    const result = await this.#run<ZattoResult>("import-zatto", {});
    if (!result) return;
    this.#host.notice(messages.imported(result));
  }

  async #exportList(): Promise<void> {
    const answer = await ask(
      messages.exportList,
      [messages.exportHint],
      [
        { value: "list", label: messages.exportInOrder, kind: "primary" },
        { value: "path", label: messages.exportByPath },
      ],
    );
    if (answer === null || !this.#data) return;
    const parameters = new URLSearchParams({
      workspace: this.#data.active,
      sort: answer,
    });
    this.#host.download(`/workspaces/export?${parameters}`);
  }
}
