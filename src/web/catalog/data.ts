import type { ConversationView } from "../../chat.js";
import type { CommentsView, CommentView } from "../../comments.js";
import type { OpenedDocument } from "../../messages.js";
import type { SearchView, WorkspacesView } from "../../workspaces.js";

export const PLAN: OpenedDocument = {
  id: "plan",
  name: "plan.md",
  path: "/work/docs/plan.md",
  kind: "markdown",
  version: "1",
};

const entryOf = (id: string, title: string, missing = false) => ({
  id,
  path: `/work/docs/${id}.md`,
  key: `/work/docs/${id}.md`,
  name: `${id}.md`,
  title,
  favorite: id === "plan",
  missing,
});
const WORKSPACES: WorkspacesView = {
  active: "work",
  workspaces: [
    { id: "work", name: "Work", count: 3, description: "", directories: [] },
  ],
  guide: "",
  entries: [
    entryOf("plan", "Release plan"),
    entryOf("notes", "Meeting notes"),
    entryOf("draft", "Draft", true),
  ],
  favorites: ["plan"],
  picker: false,
};

const AT = Date.UTC(2027, 0, 1);
const commentOf = (
  id: string,
  author: CommentView["author"],
  text: string,
): CommentView => ({
  id,
  author,
  client: author === "agent" ? "claude" : null,
  createdAt: AT,
  text,
  html: author === "agent" ? `<p>${text}</p>` : null,
  images: [],
});
const COMMENTS: CommentsView = {
  path: PLAN.path,
  threads: [
    {
      id: "a1",
      anchor: { exact: "Ship the viewer first.", prefix: "", suffix: "" },
      detached: false,
      resolved: false,
      delivery: null,
      unread: true,
      comments: [
        commentOf("1", "user", "Why the viewer first?"),
        commentOf("2", "agent", "Everything else is opened from it."),
      ],
    },
    {
      id: "a2",
      anchor: null,
      detached: false,
      resolved: false,
      delivery: "waiting",
      unread: false,
      comments: [commentOf("3", "user", "Add the dates.")],
    },
  ],
  review: { id: "r1", client: "codex" },
  files: [
    {
      path: "/work/docs/notes.md",
      name: "notes.md",
      open: 2,
      resolved: 0,
      unread: 1,
      thinking: false,
      reviewing: false,
      missing: false,
    },
  ],
};

const CONVERSATION: ConversationView = {
  session: "s1",
  state: "waiting",
  folder: "/work",
};

export const SEARCH: SearchView = {
  query: "viewer",
  matches: 2,
  truncated: false,
  files: [
    {
      id: "plan",
      path: PLAN.path,
      name: PLAN.name,
      title: "Release plan",
      matches: 2,
      lines: [
        {
          line: 12,
          text: "Ship the viewer first.",
          ranges: [{ start: 9, end: 15 }],
          first: 0,
        },
        {
          line: 30,
          text: "The viewer reloads by itself.",
          ranges: [{ start: 4, end: 10 }],
          first: 1,
        },
      ],
    },
  ],
  unreadable: [],
};

/** サーバーの代わりに返す見本のデータ。 */
export function answer(path: string): object {
  switch (path) {
    case "/workspaces":
      return WORKSPACES;
    case "/comments":
      return COMMENTS;
    case "/chat":
      return CONVERSATION;
    case "/search":
      return SEARCH;
    default:
      return {};
  }
}
