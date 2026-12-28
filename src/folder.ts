import { readdir } from "node:fs/promises";
import path from "node:path";
import { documentKind } from "./documents.js";
import { WorkspaceError } from "./workspace-store.js";
import { WORKSPACE_LIMITS } from "./workspaces.js";

/**
 * フォルダーの中の Markdown と HTML を、場所の順に返す。
 * シンボリックリンク、名前が . で始まるもの、node_modules はたどらない。
 */
export async function listFolder(
  folder: string,
  recursive: boolean,
): Promise<string[]> {
  const files: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    const items = await readdir(directory, { withFileTypes: true });
    items.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const item of items) {
      if (item.name.startsWith(".") || item.name === "node_modules") continue;
      const file = path.join(directory, item.name);
      if (item.isFile() && documentKind(file)) files.push(file);
      // 中のフォルダーに読めないものがあっても、ほかは足す
      else if (recursive && item.isDirectory())
        await visit(file).catch(rethrow);
      if (files.length > WORKSPACE_LIMITS.added)
        throw new WorkspaceError(
          `The folder has more than ${WORKSPACE_LIMITS.added} files.`,
          "too-many",
        );
    }
  };
  const rethrow = (error: unknown) => {
    if (error instanceof WorkspaceError) throw error;
  };
  await visit(folder);
  return files;
}
