/** 一覧に入れたファイル。 */
export interface WorkspaceEntry {
  id: string;
  path: string;
  title: string;
  addedAt: number;
  favorite?: boolean;
  /** お気に入りの中での順。一覧の順とは別に持つ。 */
  favoriteRank?: number;
}

export interface Workspace {
  id: string;
  name: string;
  /** 一覧の順。 */
  entries: WorkspaceEntry[];
  /** 何を置くかの説明。エージェントが振り分けに使う。 */
  description?: string;
  /** 紐づけたディレクトリー。中のファイルは、行き先を決めずに足すとここに入る。 */
  directories?: string[];
}

export interface WorkspaceData {
  version: 1;
  /** 画面で選んでいるワークスペース。 */
  active: string;
  workspaces: Workspace[];
  /** 利用者が書いた、振り分けの方針。 */
  guide?: string;
  /** ディレクトリーごとに、紐づけを最後に提案した時刻。 */
  suggested?: Record<string, number>;
}

export const WORKSPACE_LIMITS = {
  name: 100,
  description: 500,
  guide: 2000,
  directories: 50,
  /** 1 回に足せるファイルの数。 */
  added: 2000,
} as const;

/** 画面に渡すファイル。 */
export interface ListedEntry {
  id: string;
  path: string;
  name: string;
  title: string;
  /** コメントの path と照らす場所。シンボリックリンクを解いたもの。 */
  key: string;
  favorite: boolean;
  /** ファイルが見つからないか。 */
  missing: boolean;
}

/** 画面に渡す一覧。entries と favorites は、選んでいるワークスペースのもの。 */
export interface WorkspacesView {
  active: string;
  workspaces: Array<{
    id: string;
    name: string;
    count: number;
    description: string;
    directories: string[];
  }>;
  guide: string;
  entries: ListedEntry[];
  /** お気に入りの順に並べた id。 */
  favorites: string[];
  /** ファイルを選ぶ OS の画面を出せるか。 */
  picker: boolean;
  /** 取り込める zatto のデータがあるか。 */
  zatto: boolean;
}

/** zatto のデータを取り込んだ結果。 */
export interface ZattoResult {
  files: number;
  threads: number;
  /** 見つからなかった画像の数。 */
  lostImages: number;
  /** 読めない形なので飛ばしたスレッド。 */
  lostThreads: number;
  /** 開けない種類なので飛ばしたファイル。 */
  skipped: string[];
}

/** ファイルを足した結果。folder があれば、中のフォルダーも含めるかを選んでから足し直す。 */
export type AddResult =
  { folder: string } | { added: number; existing: number; skipped: string[] };

/** 一覧の書き出しと読み込みに使う形。zatto が書き出したものも読める。 */
export interface ListExchange {
  format: "tako-markdown-list";
  version: 1;
  entries: Array<{ path: string }>;
}

export const SEARCH_LIMITS = {
  query: 256,
  files: 500,
  fileBytes: 10 * 1024 * 1024,
  totalBytes: 100 * 1024 * 1024,
  fileMatches: 200,
  matches: 1000,
  snippet: 160,
} as const;

export interface SearchLine {
  /** 元の文の行。1 から数える。 */
  line: number;
  text: string;
  /** text の中の、一致した範囲。 */
  ranges: Array<{ start: number; end: number }>;
  /** ファイルの中で何番目の一致から始まるか。0 から数える。 */
  first: number;
}

export interface SearchFile {
  id: string;
  path: string;
  name: string;
  title: string;
  matches: number;
  lines: SearchLine[];
}

export interface SearchView {
  query: string;
  matches: number;
  /** 上限に達して、すべては探していないか。 */
  truncated: boolean;
  files: SearchFile[];
  /** 読めなかったファイル。 */
  unreadable: string[];
}

/** お気に入りを、その順に並べる。順のないものは、一覧の順で後ろに置く。 */
export function orderedFavorites<
  T extends Pick<WorkspaceEntry, "favorite" | "favoriteRank">,
>(entries: readonly T[]): T[] {
  return entries
    .filter(({ favorite }) => favorite)
    .sort(
      (a, b) =>
        (a.favoriteRank ?? Number.MAX_SAFE_INTEGER) -
        (b.favoriteRank ?? Number.MAX_SAFE_INTEGER),
    );
}
