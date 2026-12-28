import { messages } from "../language.js";

/** サーバーの操作を呼ぶ。body があれば POST で送る。 */
export async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const value = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(value.message), { code: value.code });
  return value as T;
}

export function reasonOf(error: unknown): string {
  switch ((error as { code?: string }).code) {
    case "not-found":
      return messages.notFound;
    case "unlisted":
      return `${messages.unlisted} ${(error as Error).message}`;
    case "unsupported":
      return messages.unsupported;
    case "too-large":
      return messages.tooLarge;
    case "unreadable":
      return messages.unreadable;
    case "no-files":
      return messages.noDocuments;
    case "too-many":
      return messages.tooMany;
    case "not-absolute":
      return messages.notAbsolute;
    case "no-zatto":
    case "not-zatto":
      return messages.zattoUnreadable;
    case "not-list":
      return messages.notList;
    case "picker":
      return messages.pickerFailed;
    case "changed":
      return messages.taskChanged;
    default:
      return messages.failed;
  }
}
