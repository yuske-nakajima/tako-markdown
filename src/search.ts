import { stat } from "node:fs/promises";
import path from "node:path";
import { documentKind } from "./documents.js";
import { readDocument } from "./encoding.js";
import { decodeEntities } from "./html.js";
import {
  SEARCH_LIMITS,
  type SearchFile,
  type SearchLine,
  type SearchView,
  type WorkspaceEntry,
} from "./workspaces.js";

/** 文の途中に書くタグ。前後の文字はつながって読める。 */
const INLINE =
  /^<\/?(?:a|abbr|b|bdi|bdo|cite|code|del|dfn|em|font|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr)[\s/>]/i;

/** タグと見えない部分を、行の数を変えずに除く。 */
function visibleLines(html: string): string[] {
  const blank = (part: string) => part.replace(/[^\n]+/g, " ");
  return html
    .replace(/\r\n?/g, "\n")
    .replace(
      /<(script|style|title|noscript|template)\b[\s\S]*?<\/\1\s*>/gi,
      blank,
    )
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/<[^>]*>/g, (tag) =>
      INLINE.test(tag) ? tag.replace(/[^\n]+/g, "") : blank(tag),
    )
    .split("\n")
    .map((line) => decodeEntities(line).trimEnd());
}

function matcherOf(query: string): RegExp {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

/** 長い行は、最初の一致の周りだけを切り出す。 */
function snippetOf(line: string, found: SearchLine["ranges"]) {
  const first = found[0]?.start ?? 0;
  const lead =
    line.length > SEARCH_LIMITS.snippet ? Math.max(0, first - 40) : 0;
  const indent = line.slice(lead).search(/\S|$/);
  const start = Math.min(lead + indent, first);
  const end = start + SEARCH_LIMITS.snippet;
  return {
    text: line.slice(start, end),
    ranges: found
      .filter((range) => range.start < end)
      .map((range) => ({
        start: range.start - start,
        end: Math.min(range.end, end) - start,
      })),
  };
}

/** 一覧のファイルの中身と名前から、文字をそのまま探す。大文字と小文字は区別しない。 */
export async function searchEntries(
  entries: readonly WorkspaceEntry[],
  query: string,
): Promise<SearchView> {
  const view: SearchView = {
    query,
    matches: 0,
    truncated: entries.length > SEARCH_LIMITS.files,
    files: [],
    unreadable: [],
  };
  if (!query.trim()) return { ...view, truncated: false };
  const matcher = matcherOf(query);
  let bytes = 0;
  for (const entry of entries.slice(0, SEARCH_LIMITS.files)) {
    if (view.matches >= SEARCH_LIMITS.matches) {
      view.truncated = true;
      break;
    }
    const info = await stat(entry.path).catch(() => null);
    const size =
      info?.isFile() && info.size <= SEARCH_LIMITS.fileBytes ? info.size : null;
    if (bytes + (size ?? 0) > SEARCH_LIMITS.totalBytes) {
      view.truncated = true;
      break;
    }
    bytes += size ?? 0;
    const source =
      size === null ? null : await readDocument(entry.path).catch(() => null);
    if (source === null) view.unreadable.push(entry.path);
    const file: SearchFile = {
      id: entry.id,
      path: entry.path,
      name: path.basename(entry.path),
      title: entry.title,
      matches: 0,
      lines: [],
    };
    const lines =
      source === null
        ? []
        : documentKind(entry.path) === "html"
          ? visibleLines(source)
          : source.split(/\r\n|\r|\n/);
    const limit = Math.min(
      SEARCH_LIMITS.fileMatches,
      SEARCH_LIMITS.matches - view.matches,
    );
    for (const [index, line] of lines.entries()) {
      const found = [...line.matchAll(matcher)].map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
      }));
      if (found.length === 0) continue;
      const kept = found.slice(0, limit - file.matches);
      if (kept.length > 0)
        file.lines.push({
          line: index + 1,
          first: file.matches,
          ...snippetOf(line, kept),
        });
      file.matches += kept.length;
      if (kept.length < found.length) {
        view.truncated = true;
        break;
      }
    }
    view.matches += file.matches;
    const named = [file.name, file.title].some(
      (text) => text.search(matcher) >= 0,
    );
    if (file.matches > 0 || named) view.files.push(file);
  }
  return view;
}
