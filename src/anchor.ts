import {
  AMBIGUOUS_MARGIN,
  alignPassage,
  compactText,
  MAX_FUZZY_LENGTH,
  MIN_SIMILARITY,
  type Passage,
  similarWindows,
} from "./passage.js";

/** コメントした文章。位置ではなく中身で覚え、文書が変わっても探し直せるようにする。 */
export interface Anchor {
  exact: string;
  prefix: string;
  suffix: string;
}

export const MAX_ANCHOR_LENGTH = 2_000;
export const CONTEXT_LENGTH = 64;

/** この文字数以上の文章は、1 か所だけにあれば、前後の文が変わっていても同じ文章とみなす。 */
const SELF_IDENTIFYING_LENGTH = 16;
/** 前後の文のうち、一致を求める文字数の割合。 */
const MIN_CONTEXT_SCORE = 0.5;
/** これより短い文章は、数文字の違いで別の文章になるため、あいまい一致を試さない。 */
const MIN_FUZZY_LENGTH = 4;

export function isAnchor(value: unknown): value is Anchor {
  if (typeof value !== "object" || value === null) return false;
  const { exact, prefix, suffix } = value as Record<string, unknown>;
  return (
    typeof exact === "string" &&
    exact.trim() !== "" &&
    exact.length <= MAX_ANCHOR_LENGTH &&
    typeof prefix === "string" &&
    prefix.length <= CONTEXT_LENGTH &&
    typeof suffix === "string" &&
    suffix.length <= CONTEXT_LENGTH
  );
}

/** 空白を除いた文書の中の範囲を、前後の文と一緒に覚える。 */
export function anchorAt(
  text: string,
  { start, end }: Passage,
  exact = text.slice(start, end),
): Anchor {
  return {
    exact,
    prefix: text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    suffix: text.slice(end, end + CONTEXT_LENGTH),
  };
}

/** 前後の文のうち、範囲に隣り合って一致する文字数の割合。 */
function contextScore(
  text: string,
  { start, end }: Passage,
  prefix: string,
  suffix: string,
): number {
  const total = prefix.length + suffix.length;
  if (total === 0) return 0;
  let before = 0;
  while (
    before < prefix.length &&
    text[start - 1 - before] === prefix[prefix.length - 1 - before]
  )
    before += 1;
  let after = 0;
  while (after < suffix.length && text[end + after] === suffix[after])
    after += 1;
  return (before + after) / total;
}

/**
 * 文書が変わったあとに、コメントした文章を探し直す。
 * @param text 空白を除いた文書の文字
 * @returns 同じ文章と判断できる箇所がないか、1 つに決められないときは null
 */
export function locateAnchor(text: string, anchor: Anchor): Passage | null {
  const exact = compactText(anchor.exact);
  if (!exact) return null;
  const prefix = compactText(anchor.prefix);
  const suffix = compactText(anchor.suffix);
  const score = (passage: Passage) =>
    contextScore(text, passage, prefix, suffix);

  const found: Array<Passage & { score: number }> = [];
  for (let at = text.indexOf(exact); at >= 0; at = text.indexOf(exact, at + 1))
    found.push({
      start: at,
      end: at + exact.length,
      score: score({ start: at, end: at + exact.length }),
    });
  found.sort((a, b) => b.score - a.score);
  const [best, second] = found;
  if (best) {
    const alone = found.length === 1;
    if (
      (alone && exact.length >= SELF_IDENTIFYING_LENGTH) ||
      (alone && prefix === "" && suffix === "") ||
      (best.score >= MIN_CONTEXT_SCORE && best.score !== second?.score)
    )
      return { start: best.start, end: best.end };
  }

  if (exact.length < MIN_FUZZY_LENGTH || exact.length > MAX_FUZZY_LENGTH)
    return null;
  const similar = similarWindows(text, exact)
    .map((start) => alignPassage(text, exact, start))
    .filter((match) => match !== null)
    .filter(({ similarity }) => similarity >= MIN_SIMILARITY)
    .map((match) => ({ ...match, context: score(match) }))
    .filter(
      ({ context }) =>
        exact.length >= SELF_IDENTIFYING_LENGTH || context >= MIN_CONTEXT_SCORE,
    )
    .map((match) => ({ ...match, rank: match.similarity + match.context / 4 }))
    .sort((a, b) => b.rank - a.rank);
  const [first, next] = similar;
  if (
    !first ||
    (next &&
      next.start !== first.start &&
      first.rank - next.rank <= AMBIGUOUS_MARGIN)
  )
    return null;
  return { start: first.start, end: first.end };
}
