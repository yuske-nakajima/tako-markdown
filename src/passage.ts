/** 空白を除いた文字列の中の範囲。 */
export interface Passage {
  start: number;
  end: number;
}

/** あいまい一致で同じ文章とみなす類似度。1 から「編集距離 / 文字数」を引いた値。 */
export const MIN_SIMILARITY = 0.7;
/** これより短い文章は、数文字の違いで別の文章になるため、あいまい一致を試さない。 */
const MIN_FUZZY_LENGTH = 16;
/** 編集距離の計算は長さの 2 乗に比例するので、長い文章では試さない。 */
export const MAX_FUZZY_LENGTH = 2000;
const FUZZY_CANDIDATES = 3;
/** 候補の類似度の差がこれ以下なら、どちらか決められない。 */
export const AMBIGUOUS_MARGIN = 0.02;

/** 空白をすべて除く。描いた文書の文字は、元の文と改行の位置が違う。 */
export function compactText(value: string): string {
  return value.replace(/\s+/g, "");
}

/**
 * 文書から文章を探す。from より後ろの最初の一致、文書全体の最初の一致、よく似た 1 か所の順に試す。
 * @param text 空白を除いた文書の文字
 * @param quotes 文章の候補。先に試すものから並べる
 * @returns 見つからないか、似た箇所が複数あって決められないときは null
 */
export function locatePassage(
  text: string,
  quotes: string[],
  from = 0,
): Passage | null {
  const compact = quotes.map(compactText).filter(Boolean);
  for (const start of new Set([from, 0]))
    for (const quote of compact) {
      const at = text.indexOf(quote, start);
      if (at >= 0) return { start: at, end: at + quote.length };
    }
  for (const quote of compact) {
    const similar = locateSimilar(text, quote);
    if (similar) return similar;
  }
  return null;
}

function locateSimilar(text: string, quote: string): Passage | null {
  if (quote.length < MIN_FUZZY_LENGTH || quote.length > MAX_FUZZY_LENGTH)
    return null;
  const found = similarWindows(text, quote)
    .map((start) => alignPassage(text, quote, start))
    .filter((match) => match !== null)
    .filter(({ similarity }) => similarity >= MIN_SIMILARITY)
    .sort((a, b) => b.similarity - a.similarity);
  const [best, second] = found;
  if (
    !best ||
    (second &&
      second.start !== best.start &&
      best.similarity - second.similarity <= AMBIGUOUS_MARGIN)
  )
    return null;
  return { start: best.start, end: best.end };
}

/**
 * 2 文字の組の重なりが多い、互いに重ならない範囲の先頭を返す。
 * 編集距離の計算は文書全体に対しては重いため、ここで範囲を絞る。
 */
export function similarWindows(text: string, pattern: string): number[] {
  const size = Math.min(pattern.length, text.length);
  if (size < 2) return [];
  const remaining = new Map<string, number>();
  for (let index = 0; index + 1 < pattern.length; index += 1) {
    const pair = pattern.slice(index, index + 2);
    remaining.set(pair, (remaining.get(pair) ?? 0) + 1);
  }
  let overlap = 0;
  const add = (pair: string) => {
    const left = remaining.get(pair);
    if (left === undefined) return;
    remaining.set(pair, left - 1);
    if (left > 0) overlap += 1;
  };
  const remove = (pair: string) => {
    const left = remaining.get(pair);
    if (left === undefined) return;
    remaining.set(pair, left + 1);
    if (left >= 0) overlap -= 1;
  };
  const overlaps = new Int32Array(text.length - size + 1);
  for (let index = 0; index + 1 < size; index += 1)
    add(text.slice(index, index + 2));
  overlaps[0] = overlap;
  for (let start = 1; start < overlaps.length; start += 1) {
    remove(text.slice(start - 1, start + 1));
    add(text.slice(start + size - 2, start + size));
    overlaps[start] = overlap;
  }
  const windows: number[] = [];
  while (windows.length < FUZZY_CANDIDATES) {
    let best = -1;
    let most = 0;
    for (const [start, count] of overlaps.entries())
      if (count > most) {
        best = start;
        most = count;
      }
    if (best < 0) break;
    windows.push(best);
    overlaps.fill(0, Math.max(0, best - size + 1), best + size);
  }
  return windows;
}

/** 範囲の周りで、文章に最も近い部分とその類似度を返す。 */
export function alignPassage(
  text: string,
  pattern: string,
  windowStart: number,
): (Passage & { similarity: number }) | null {
  const margin = Math.ceil(pattern.length / 2);
  const regionStart = Math.max(0, windowStart - margin);
  const region = text.slice(regionStart, windowStart + pattern.length + margin);
  const { end, distance } = bestEnd(region, pattern);
  // 終わりから逆向きに同じ計算をすると、最も近い部分の先頭が分かる
  const reverse = (value: string) => value.split("").reverse().join("");
  const length = bestEnd(reverse(region.slice(0, end)), reverse(pattern)).end;
  if (!length) return null;
  return {
    start: regionStart + end - length,
    end: regionStart + end,
    similarity: 1 - distance / Math.max(pattern.length, length),
  };
}

/** 文章を部分文字列として照合する編集距離（Sellers 法）で、最も近い部分の終わりを返す。 */
function bestEnd(
  text: string,
  pattern: string,
): { end: number; distance: number } {
  let column = Int32Array.from(
    { length: pattern.length + 1 },
    (_, index) => index,
  );
  let best = { end: 0, distance: pattern.length };
  for (let at = 0; at < text.length; at += 1) {
    const next = new Int32Array(pattern.length + 1);
    for (let row = 1; row <= pattern.length; row += 1) {
      const cost = pattern[row - 1] === text[at] ? 0 : 1;
      next[row] = Math.min(
        (column[row - 1] ?? 0) + cost,
        (column[row] ?? 0) + 1,
        (next[row - 1] ?? 0) + 1,
      );
    }
    const distance = next[pattern.length] ?? 0;
    if (distance < best.distance) best = { end: at + 1, distance };
    column = next;
  }
  return best;
}
