import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DATA_DIRECTORY_ENV } from "@yuske-nakajima/tako-plugin-kit/runtime";

/** tako が、動いているサーバーの識別子とポートを書くファイル。 */
function runtimeFile(env: NodeJS.ProcessEnv): string {
  return env.TAKO_RUNTIME_FILE
    ? path.resolve(env.TAKO_RUNTIME_FILE)
    : path.join(os.homedir(), ".tako/server.json");
}

/** 覚えていた tako が、いまも同じポートで動いているか。ポートは、止まったあとに別のプロセスが使うことがある。 */
export async function isTakoRunning(
  { takoInstanceId, takoUrl }: { takoInstanceId: string; takoUrl: string },
  env = process.env,
): Promise<boolean> {
  try {
    const record = JSON.parse(await readFile(runtimeFile(env), "utf8"));
    return (
      record?.instanceId === takoInstanceId &&
      String(record.port) === new URL(takoUrl).port
    );
  } catch {
    return false;
  }
}

/**
 * tako が場所を渡すのはサーバーだけなので、MCP とコマンドは、tako と同じ決め方で探す。
 * tako は、記録のファイルと同じディレクトリーの data に置く。
 */
export function dataDirectory(env = process.env): string {
  if (env[DATA_DIRECTORY_ENV]) return env[DATA_DIRECTORY_ENV];
  return path.join(path.dirname(runtimeFile(env)), "data/markdown");
}
