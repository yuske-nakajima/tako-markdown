import {
  listenTakoInit,
  listenTakoPoint,
  TAKO_REFERENCE_LIMIT,
  type TakoPointRequest,
} from "@yuske-nakajima/tako-plugin-kit";
import type { OpenedDocument, PaneLayout } from "../../messages.js";
import type { Place } from "../../place.js";
import { copyText } from "../copy.js";
import { isFindKey } from "../find-key.js";
import { messages } from "../language.js";
import { CommentsPanel } from "./comments.js";
import { setUpDivider } from "./divider.js";
import { icon } from "./dom.js";
import { FilesPanel } from "./files.js";
import { FindBar } from "./find-bar.js";
import { markOf, selectionOf } from "./reference.js";
import { reasonOf, request } from "./request.js";
import { listenTakoLocation, setTakoLocation } from "./tako-location.js";
import { parseStep, type Step, Trail } from "./trail.js";
import { Viewer } from "./viewer.js";
import { Viewing } from "./viewing.js";

interface Opened {
  document: OpenedDocument;
  place: Place;
}

const find = <T extends Element>(selector: string) =>
  document.querySelector<T>(selector) as T;
const select = find<HTMLSelectElement>("#documents");
const tocButton = find<HTMLButtonElement>("#toc");
const wideButton = find<HTMLButtonElement>("#wide");
const listButton = find<HTMLButtonElement>("#list");
const searchButton = find<HTMLButtonElement>("#search");
const filesRoot = find<HTMLElement>("#files");
const divider = find<HTMLElement>("#divider");
const talkButton = find<HTMLButtonElement>("#talk");
const empty = find<HTMLElement>("#empty");
const notice = find<HTMLElement>("#notice");
const noticeText = find<HTMLElement>("#notice p");
const dismiss = find<HTMLButtonElement>("#notice button");

let reducedMotion = false;
/** 後から始めた操作が、先の操作の遅れた結果に上書きされないようにする番号。 */
let latest = 0;

function showNotice(text: string): void {
  noticeText.textContent = text;
  notice.hidden = text === "";
}

async function refreshList(): Promise<void> {
  const documents = await request<OpenedDocument[]>("/documents");
  select.replaceChildren(
    ...documents.map(({ id, name, path }) => {
      const option = new Option(`${name} — ${path}`, id);
      option.title = path;
      return option;
    }),
  );
  if (viewer.document) select.value = viewer.document.id;
  select.title = viewer.document?.path ?? "";
  select.hidden = documents.length === 0;
  empty.hidden = documents.length > 0;
}

/**
 * 文書を開いて出す。より新しい操作が始まっていたら、何もせず null を返す。
 * 利用者の操作でないときは、履歴を増やさない。tako の画面と履歴を分け合うので、
 * 増やすと、tako が自分で積んだ履歴を戻す操作がペインに効いてしまう。
 * @param options.pointed 利用者が選んでいない文書か。"claude" は、Claude が開くとき
 * @param options.top 別の文書を出すときの、最初の位置
 * @param options.at 出したあとに移る、文書の中の場所。なければ移らない
 */
async function display(
  open: () => Promise<Opened>,
  {
    byUser = true,
    pointed: isPointed = false,
    top = null,
    at: returnAt = null,
  }: {
    byUser?: boolean;
    pointed?: boolean | "claude";
    top?: number | null;
    at?: string | null;
  } = {},
): Promise<Opened | null> {
  latest += 1;
  const current = latest;
  const opened = await open();
  await viewer.visible();
  if (current !== latest) return null;
  const { path } = opened.document;
  const { fragment } = opened.place;
  const at = fragment ? `#${fragment}` : "";
  const byClaude = isPointed === "claude";
  // 利用者が開いた文書の中を Claude が指しても、利用者の場所のままにする
  const pointed = byClaude
    ? trail.step.path !== path || trail.step.pointed
    : isPointed;
  const record = () =>
    trail[byUser ? "move" : "amend"]({
      path,
      pointed,
      ...((at || path !== trail.step.path) && { at }),
    });
  // 読み込みを待ってから積むと、待つ間に tako が積んだ履歴の上に乗る
  record();
  try {
    await viewer.show(opened.document, top ?? 0);
  } catch (error) {
    if (current === latest) stayOnShown();
    throw error;
  }
  // より新しい操作が失敗すると、この文書が出たままになるので、出ていれば知らせる
  if (viewer.reading?.path === path)
    viewing.open(opened.document, { pointed, byClaude });
  if (current !== latest) return null;
  // 待つ間に、前の文書の中を移っていることがある
  if (trail.step.path !== path) record();
  // 一覧を読み直す間に利用者が動いても、元に戻さない
  if (returnAt !== null)
    await viewer.returnTo(opened.document, returnAt, top).catch(() => {});
  showNotice("");
  await refreshList().catch((error) => showNotice(reasonOf(error)));
  return opened;
}

/** 開けなかった場所を履歴に残さず、出ている文書に合わせる。 */
function stayOnShown(): void {
  trail.amend({
    path: viewer.document?.path ?? null,
    at: "",
    pointed: viewing.isPointed,
  });
}

function openExternal(href: string): void {
  const url = href.startsWith("//") ? `https:${href}` : href;
  // tako の枠が新しいタブを許していないと開けないので、写せるようリンクを出す
  const opened = /^https?:/i.test(url) ? window.open(url, "_blank") : null;
  if (opened) opened.opener = null;
  else showNotice(`${messages.link} ${url}`);
}

async function openLink(from: string, href: string): Promise<void> {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(href) && !/^file:/i.test(href)) {
    openExternal(href);
    return;
  }
  try {
    const opened = await display(() =>
      request<Opened>("/open-link", { from, href }),
    );
    if (opened?.place.fragment)
      await viewer
        .place(opened.document, opened.place, null)
        .catch(() => false);
  } catch (error) {
    showNotice(reasonOf(error));
  }
}

async function point(
  { target, style, message }: TakoPointRequest,
  highlights: boolean,
): Promise<boolean> {
  try {
    const opened = await display(() => request<Opened>("/open", { target }), {
      byUser: false,
      pointed: "claude",
    });
    if (!opened) return false;
    revealDocument();
    return await viewer.place(
      opened.document,
      opened.place,
      highlights ? { style, message, reducedMotion } : null,
    );
  } catch (error) {
    // code があるのは、ファイルを開けない理由がわかっているとき。
    // ほかは場所の有無がわからないので、返事をせず、画面が答えないことを tako に伝えさせる
    if ((error as { code?: string }).code === undefined)
      return new Promise(() => {});
    showNotice(reasonOf(error));
    return false;
  }
}

/** 一覧と文書を横に並べられる幅か。 */
const roomy = window.matchMedia("(min-width: 720px)");
/** 一覧と文書とコメントを横に並べられる幅か。 */
const spacious = window.matchMedia("(min-width: 900px)");

let layout: PaneLayout = {
  readable: true,
  toc: false,
  files: false,
  filesWidth: 0,
  view: "list",
};

function applyLayout(next: PaneLayout): void {
  layout = next;
  viewer.setLayout({ readable: layout.readable, toc: layout.toc });
  tocButton.setAttribute("aria-pressed", String(layout.toc));
  wideButton.setAttribute("aria-pressed", String(!layout.readable));
}

function changeLayout(change: Partial<PaneLayout>): void {
  applyLayout({ ...layout, ...change });
  void request("/layout", change).catch((error) => showNotice(reasonOf(error)));
}

function showFiles(open: boolean): void {
  filesRoot.hidden = !open;
  divider.hidden = !open;
  listButton.setAttribute("aria-pressed", String(open));
  if (open && !spacious.matches) comments.setOpen(false);
}

function toggleFiles(): void {
  const open = filesRoot.hidden === true;
  showFiles(open);
  // 狭いときの開閉は、その場だけのものにする
  if (!roomy.matches) return;
  trail.move({ files: open });
  changeLayout({ files: open });
}

/** 一覧が文書を覆っていれば、閉じて文書を見せる。 */
function revealDocument(): void {
  if (!roomy.matches) showFiles(false);
}

async function saveTask(
  id: string,
  task: { index: number; checked: boolean; revision: string },
): Promise<string | null> {
  try {
    const { index, checked, revision } = task;
    const saved = await request<{ revision: string }>("/task", {
      id,
      index,
      checked,
      revision,
    });
    return saved.revision;
  } catch (error) {
    showNotice(reasonOf(error));
    return null;
  }
}

const viewing = new Viewing((path) => {
  // 別の文書に移っている途中なら、その場所の印は変えない
  if (trail.step.path === path && trail.step.pointed)
    trail.amend({ pointed: false });
});
const viewer = new Viewer(find<HTMLElement>("#viewer"), {
  onLink: (from, href) => void openLink(from, href),
  onJump: (path, at) => {
    trail.move({ path, at, pointed: false });
    viewing.work();
  },
  onCloseToc: () => changeLayout({ toc: false }),
  onTask: saveTask,
  onShown: () => {
    // 幅と目次を変えられるのは、このプラグインが描く Markdown だけ
    wideButton.hidden = viewer.document?.kind !== "markdown";
    tocButton.hidden = !viewer.hasToc;
    talkButton.hidden = viewer.document === null;
    searchButton.hidden = viewer.document === null;
    files.setCurrent(viewer.document?.path ?? null);
    findBar.refresh();
    refreshComments();
  },
  onComment: (anchor) => comments.start(anchor),
  onQuote: (document, selected) => {
    const selection = selectionOf(document, selected);
    showNotice(
      !copyText(markOf(selection))
        ? messages.copyFailed
        : selection.text.length > TAKO_REFERENCE_LIMIT.text
          ? messages.quoteCut
          : messages.quoteCopied,
    );
  },
  onSelect: (document, selected) => viewing.select(document, selected),
  onOpenThread: (id) => comments.openThread(id),
  onThreadsPlaced: (ids) => comments.setPlaced(ids),
  onFound: (result) => findBar.setResult(result),
  onOpenFind: () => findBar.open(),
});
const findBar = new FindBar(
  find<HTMLElement>("#find"),
  searchButton,
  (query, to) => viewer.find(query, to),
);
const comments = new CommentsPanel(find<HTMLElement>("#comments"), talkButton, {
  document: () => viewer.document,
  setThreads: (threads, active) => viewer.setThreads(threads, active),
  showThread: (id) => viewer.showThread(id),
  openFile: (path) => void openFile(path),
  openLink: openExternal,
  notice: showNotice,
  onFiles: (commented) => files.setComments(commented),
  onFolder: (path, folder) => viewing.setFolder(path, folder),
  onOpen: () => {
    if (spacious.matches) return;
    showFiles(false);
    if (roomy.matches) trail.amend({ files: false });
  },
});
const files = new FilesPanel(filesRoot, {
  openFile: (path) => {
    revealDocument();
    void openFile(path);
  },
  openResult: (path, query, lines) => {
    revealDocument();
    void openFile(path).then((opened) => {
      if (opened) findBar.search(query, { lines });
    });
  },
  download: (url) => openExternal(new URL(url, window.location.href).href),
  notice: showNotice,
  onView: (view) => {
    trail.move({ view });
    changeLayout({ view });
  },
  onQuery: (query) => trail.amend({ query }),
});
/** ペインを出し始めるときの場所。出し終える前に戻る・進むで移ったら、移った先にする。 */
let asked: Partial<Step> = {};
/** 待ちきれずにペインを出し始めたか。そのあと利用者が動いていれば、最初の場所が届いても移らない。 */
let isStarted = false;
const trail = new Trail({
  write: setTakoLocation,
  reading: () => viewer.reading,
  onReturn: returnTo,
});

const located = listenTakoLocation((location, returned) => {
  const next = !returned && trail.isMoved ? null : location;
  if (next !== null) asked = parseStep(next);
  if (returned || isStarted) trail.receive(next);
  else if (next !== null) trail.start(next);
});

/**
 * URL にあったファイルを開く。ほかのサイトも、場所を書いた tako の URL を開かせられるので、
 * 一覧にも開いた文書にもないファイルは、サーバーに断らせる。
 */
function openKnown(path: string): Promise<Opened> {
  const target = JSON.stringify({ path });
  return request<Opened>("/open", { target, known: true });
}

/** 戻る・進むで来た場所を出す。 */
async function returnTo(
  from: Step,
  to: Step,
  moved: boolean,
  top: number | null,
): Promise<void> {
  // 同じ表示を入れ直すと、まとめて外すために選んだものが消える
  if (from.view !== to.view) {
    files.setView(to.view);
    changeLayout({ view: to.view });
  }
  files.setQuery(to.query);
  if (roomy.matches) {
    showFiles(to.files);
    if (from.files !== to.files) changeLayout({ files: to.files });
  } else if (moved) showFiles(false);
  const { path } = to;
  if (path === null) return;
  const shown = viewer.document;
  if (shown?.path === path) {
    // 一覧だけが変わったときは、読んでいる位置を動かさない
    if (!moved) return;
    // ファイルが消えていても、出ている文書の中は移れる
    latest += 1;
    const current = latest;
    await viewer.show(shown).catch(() => {});
    // 読み込み中の文書に戻ったときは、出るまで、前の文書が出ている
    if (!to.pointed && viewer.reading?.path === path) viewing.work();
    if (current === latest)
      await viewer.returnTo(shown, to.at, top).catch(() => {});
    return;
  }
  try {
    await display(() => openKnown(path), {
      byUser: false,
      pointed: to.pointed,
      top,
      at: to.at,
    });
  } catch (error) {
    // code がないのは、つながらないときなど。あとで開けるので、場所を残す
    const { code } = error as { code?: string };
    if (code !== undefined && trail.step.path === path) stayOnShown();
    refreshFiles();
    showNotice(reasonOf(error));
  }
}
const setFilesWidth = setUpDivider(divider, filesRoot, (filesWidth) =>
  changeLayout({ filesWidth }),
);

function refreshFiles(): void {
  // 読めないときは、つながったときに読み直す
  void files.refresh().catch(() => {});
}

function refreshComments(): void {
  // 読めないときは、つながったときに読み直す
  void comments.refresh().catch(() => {});
}

function refreshConversation(): void {
  // 読めないときは、つながったときに読み直す
  void comments.refreshConversation().catch(() => {});
}

/** @returns 開いて出したか */
async function openFile(path: string): Promise<boolean> {
  try {
    const target = JSON.stringify({ path });
    return (await display(() => request<Opened>("/open", { target }))) !== null;
  } catch (error) {
    // ファイルが消えていたら、一覧にも出す
    refreshFiles();
    showNotice(reasonOf(error));
    return false;
  }
}

listButton.append(icon("files"));
searchButton.append(icon("find"));
listButton.addEventListener("click", toggleFiles);
window.addEventListener("keydown", (event) => {
  if (!isFindKey(event) || !viewer.document) return;
  event.preventDefault();
  findBar.open();
});
roomy.addEventListener("change", () =>
  showFiles(roomy.matches && trail.step.files),
);
divider.setAttribute("aria-label", messages.filesWidth);
for (const [button, label] of [
  [tocButton, messages.toc],
  [wideButton, messages.wide],
  [listButton, messages.files],
  [searchButton, messages.find],
] as const) {
  button.title = label;
  button.setAttribute("aria-label", label);
}
tocButton.addEventListener("click", () => changeLayout({ toc: !layout.toc }));
wideButton.addEventListener("click", () =>
  changeLayout({ readable: !layout.readable }),
);

document.documentElement.lang = messages.empty.startsWith("No") ? "en" : "ja";
empty.textContent = messages.empty;
select.setAttribute("aria-label", messages.documents);
dismiss.setAttribute("aria-label", messages.dismiss);
dismiss.title = messages.dismiss;
dismiss.addEventListener("click", () => showNotice(""));
select.addEventListener("change", () => {
  const { value } = select;
  void display(async () => {
    const chosen = (await request<OpenedDocument[]>("/documents")).find(
      ({ id }) => id === value,
    );
    if (!chosen) throw new Error("選んだ文書はもう開いていません");
    return request<Opened>("/open", { target: chosen.path });
  }).catch((error) => {
    showNotice(reasonOf(error));
    void refreshList();
  });
});

async function showChange(changed: OpenedDocument): Promise<void> {
  await viewer.visible();
  if (viewer.document?.id !== changed.id) return;
  await viewer.show(changed).catch((error) => showNotice(reasonOf(error)));
}

let changes: EventSource | null = null;
let disconnected = false;

/** 変更の知らせを受け取る。つながるまでの間の変更は、一覧から拾う。 */
function connect(): void {
  changes = new EventSource("/changes");
  changes.addEventListener(
    "message",
    (event) => void showChange(JSON.parse(event.data)),
  );
  changes.addEventListener("comments", refreshComments);
  changes.addEventListener("chat", refreshConversation);
  changes.addEventListener("workspaces", refreshFiles);
  changes.addEventListener("error", () => {
    disconnected = true;
    showNotice(messages.disconnected);
  });
  changes.addEventListener("open", () => {
    if (disconnected) showNotice("");
    disconnected = false;
    refreshComments();
    refreshConversation();
    refreshFiles();
    void request<OpenedDocument[]>("/documents").then((documents) => {
      const current = documents.find(({ id }) => id === viewer.document?.id);
      if (current) void showChange(current);
    });
  });
}

// 同じサーバーへの接続はブラウザー全体で 6 本までなので、裏のタブでは切っておく
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    changes?.close();
    changes = null;
  } else if (!changes) connect();
});
if (!document.hidden) connect();

listenTakoInit((init) => {
  reducedMotion = init.reducedMotion;
  viewer.setTheme(init.theme);
});
// 宣言の method の名前。変えたら .tako-plugin/plugin.json も合わせる
listenTakoPoint({
  "markdown.navigate": (request) => point(request, false),
  "markdown.highlight": (request) => point(request, true),
});

/** 最後に開いた文書を出す。消えていたら、その前に開いた文書を試す。 */
async function showRecent(): Promise<void> {
  await refreshList();
  let attempts = 0;
  let reason = "";
  const recent = await request<OpenedDocument[]>("/documents");
  const paths = recent.map(({ path }) => path);
  if (asked.path) paths.unshift(asked.path);
  for (const path of new Set(paths)) {
    // 待つ間に、利用者か Claude が別の文書を開いた
    if (latest !== attempts) return;
    attempts += 1;
    try {
      await display(() => openKnown(path), {
        byUser: false,
        // 最後に開いた文書は、Claude が開いたものかもしれない
        pointed: path !== asked.path || asked.pointed === true,
        at: (path === asked.path && asked.at) || null,
      });
      if (reason) showNotice(reason);
      return;
    } catch (error) {
      reason ||= reasonOf(error);
      const { code } = error as { code?: string };
      if (code === "unlisted" && latest === attempts) stayOnShown();
    }
  }
  showNotice(reason);
}
await located;
isStarted = true;
await request<PaneLayout>("/layout").then(applyLayout, () => {});
setFilesWidth(layout.filesWidth);
files.setView(asked.view ?? layout.view);
await viewer.visible();
const filesOpen = asked.files ?? layout.files;
showFiles(roomy.matches && filesOpen);
trail.amend({ view: asked.view ?? layout.view, files: filesOpen });
await files.refresh().catch((error) => showNotice(reasonOf(error)));
files.setQuery(trail.step.query);
await showRecent().catch((error) => showNotice(reasonOf(error)));
// 何も開いていなければ、狭くても一覧から選べるようにする
if (!viewer.document && !files.isEmpty) {
  showFiles(true);
  if (roomy.matches) trail.amend({ files: true });
}
