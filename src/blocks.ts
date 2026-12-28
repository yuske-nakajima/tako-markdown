import { Lexer, type Token, type Tokens } from "marked";

const countLines = (raw: string) => raw.split("\n").length - 1;

/** 字句の raw をつなぐと元の文になることを使い、ブロックごとの先頭の行を数える。 */
function collectLines(
  tokens: Token[],
  first: number,
  lines: Map<object, number>,
): void {
  let line = first;
  for (const token of tokens) {
    lines.set(token, line);
    if (token.type === "blockquote")
      collectLines((token as Tokens.Blockquote).tokens, line, lines);
    if (token.type === "list") {
      let itemLine = line;
      for (const item of (token as Tokens.List).items) {
        lines.set(item, itemLine);
        collectLines(item.tokens, itemLine, lines);
        itemLine += countLines(item.raw);
      }
    }
    line += countLines(token.raw);
  }
}

/**
 * 文書をブロックに分ける。
 * @returns lines は、ブロックと一覧の項目の先頭の行。1 から数え、文書に出てくる順に並ぶ
 */
export function readBlocks(source: string) {
  // 先頭の BOM が残ると、最初のブロックが見出しや表と読まれない
  const tokens = new Lexer({ gfm: true }).lex(source.replace(/^\uFEFF/, ""));
  const lines = new Map<object, number>();
  collectLines(tokens, 1, lines);
  return { tokens, lines };
}
