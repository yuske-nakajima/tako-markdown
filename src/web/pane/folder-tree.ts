export interface Folder<T> {
  path: string;
  /** 1 つの上のフォルダーから見た名前。中がフォルダー 1 つだけのものは、まとめて a/b と書く。 */
  name: string;
  folders: Folder<T>[];
  files: T[];
}

const compare = new Intl.Collator(undefined, { numeric: true }).compare;

/** ファイルを、置かれたフォルダーごとにまとめる。いちばん上は、すべてを含むフォルダーにする。 */
export function buildFolders<T extends { path: string; name: string }>(
  entries: readonly T[],
): Folder<T> | null {
  if (entries.length === 0) return null;
  const root: Folder<T> = { path: "", name: "", folders: [], files: [] };
  for (const entry of entries) {
    // Windows の場所は \ で区切る
    const mark = entry.path.includes("\\") ? "\\" : "/";
    let folder = root;
    const parts = entry.path.split(mark).slice(0, -1);
    for (const [index, part] of parts.entries()) {
      const path = parts.slice(0, index + 1).join(mark) || mark;
      let child = folder.folders.find((item) => item.path === path);
      if (!child) {
        child = { path, name: part || mark, folders: [], files: [] };
        folder.folders.push(child);
      }
      folder = child;
    }
    folder.files.push(entry);
  }
  return simplify(root, true);
}

function simplify<T extends { name: string }>(
  folder: Folder<T>,
  isTop: boolean,
): Folder<T> {
  let current = folder;
  let { name } = folder;
  for (
    let [only, ...rest] = current.folders;
    only && rest.length === 0 && current.files.length === 0;
    [only, ...rest] = current.folders
  ) {
    current = only;
    // いちばん上は、最後のフォルダーの名前だけにする
    name = isTop ? only.name : `${name}/${only.name}`;
  }
  return {
    path: current.path,
    name,
    folders: current.folders
      .map((child) => simplify(child, false))
      .sort((a, b) => compare(a.name, b.name)),
    files: [...current.files].sort((a, b) => compare(a.name, b.name)),
  };
}

export function filesIn<T>(folder: Folder<T>): T[] {
  return [...folder.folders.flatMap(filesIn), ...folder.files];
}
