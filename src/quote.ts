/** 選んだ文章と、文書の中での場所。 */
export interface Selected {
  text: string;
  /** 元の文の行。HTML の文書では null。 */
  lines: { start: number; end: number } | null;
  /** 文章を含む見出しを、上の階層から並べたもの。 */
  headings: string[];
}

export const SELECTED_LIMITS = { text: 50_000, heading: 200 } as const;

/** 長すぎる文章を切り、切ったことがわかる印を付ける。 */
export function cutText(text: string): string {
  return text.length > SELECTED_LIMITS.text
    ? `${text.slice(0, SELECTED_LIMITS.text - 1)}…`
    : text;
}

/** 文書の枠から届いたものは信頼できないので、形と長さを確かめる。 */
export function isSelected(value: unknown): value is Selected {
  const selected = value as Partial<Selected> | null;
  if (typeof selected !== "object" || selected === null) return false;
  const { text, lines, headings } = selected;
  return (
    typeof text === "string" &&
    text.length <= SELECTED_LIMITS.text &&
    (lines === null ||
      (Number.isInteger(lines?.start) && Number.isInteger(lines?.end))) &&
    Array.isArray(headings) &&
    headings.length <= 6 &&
    headings.every(
      (heading) =>
        typeof heading === "string" &&
        heading.length <= SELECTED_LIMITS.heading,
    )
  );
}
