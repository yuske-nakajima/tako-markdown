import path from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";

export const READ = { readOnlyHint: true, openWorldHint: false };
export const CHANGE = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};

export const absolutePath = z
  .string()
  .refine((value) => path.isAbsolute(value), "Use an absolute path");

/** ツールの結果を JSON で返す。誤りは、エージェントが直せるよう理由を返す。 */
export async function run(
  action: () => Promise<object>,
): Promise<CallToolResult> {
  try {
    return {
      content: [{ type: "text", text: JSON.stringify(await action()) }],
    };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text", text: (error as Error).message }],
    };
  }
}
