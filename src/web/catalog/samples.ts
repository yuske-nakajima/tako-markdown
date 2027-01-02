import {
  createSelectionCard,
  type SelectionCard,
} from "../document/selection-card.js";
import { messages } from "../language.js";
import { CommentsPanel } from "../pane/comments.js";
import { ask, field } from "../pane/dialog.js";
import { button, element, icon } from "../pane/dom.js";
import { FilesPanel } from "../pane/files.js";
import { FindBar } from "../pane/find-bar.js";
import { menuButton } from "../pane/menu.js";
import { openReviewDialog } from "../pane/review-dialog.js";
import { drawResults } from "../pane/search-results.js";
import { PLAN, SEARCH } from "./data.js";

export interface Sample {
  name: string;
  content: HTMLElement;
}

const noop = () => {};

function toolbar(): HTMLElement {
  const pressed = button(icon("files"), noop, { name: messages.files });
  pressed.setAttribute("aria-pressed", "true");
  return element(
    "div",
    { className: "toolbar" },
    pressed,
    element("select", {}, element("option", {}, PLAN.name)),
    button(icon("find"), noop, { name: messages.find }),
  );
}

function findBar(): HTMLElement {
  const root = element("search");
  root.id = "find";
  const bar = new FindBar(root, button("", noop), noop);
  bar.search("viewer", "first");
  bar.setResult({ current: 1, total: 2 });
  return root;
}

function files(): HTMLElement {
  const root = element("nav");
  root.id = "files";
  const panel = new FilesPanel(root, {
    openFile: (path) => panel.setCurrent(path),
    openResult: noop,
    download: noop,
    notice: noop,
    onView: noop,
    onQuery: noop,
  });
  panel.setView("list");
  panel.setCurrent(PLAN.path);
  void panel.refresh();
  return root;
}

function results(): HTMLElement {
  const root = element(
    "nav",
    {},
    element("div", { className: "results" }, ...drawResults(SEARCH, noop)),
  );
  root.id = "files";
  return root;
}

function comments(): HTMLElement {
  const root = element("aside", { hidden: true });
  root.id = "comments";
  const panel = new CommentsPanel(root, button("", noop), {
    document: () => PLAN,
    setThreads: noop,
    showThread: noop,
    openFile: noop,
    openLink: noop,
    notice: noop,
    onFiles: noop,
    onOpen: noop,
    onFolder: noop,
  });
  panel.setOpen(true);
  return root;
}

function dialogs(): HTMLElement {
  return element(
    "div",
    { className: "toolbar" },
    button(
      "Dialog",
      () =>
        void ask(
          messages.editWorkspace,
          [field(messages.workspaceName, element("input"))],
          [{ value: "save", label: messages.save, kind: "primary" }],
        ),
    ),
    button("Review", () => {
      openReviewDialog({
        connected: null,
        copy: async () => true,
        onClose: noop,
      });
    }),
    menuButton("Menu", () => [
      { label: messages.copyPath, onSelect: noop },
      { label: messages.moveUp, onSelect: noop, disabled: true },
    ]),
  );
}

function selectionCard(card: SelectionCard): HTMLElement {
  const opener = button("Select a passage", () => {
    if (card.visible) card.hide();
    else
      card.show(opener.getBoundingClientRect(), {
        lines: { start: 42, end: 50 },
        headings: ["Release plan", "Order"],
      });
  });
  return element("div", { className: "toolbar" }, opener);
}

function markdown(): HTMLElement {
  return element(
    "article",
    { className: "markdown" },
    element("h1", {}, "Release plan"),
    element("p", {}, "Run ", element("code", {}, "pnpm build"), " first."),
    element("blockquote", {}, element("p", {}, "Ship the viewer first.")),
    element(
      "div",
      { className: "code-box" },
      element("pre", {}, element("code", {}, "pnpm install\npnpm build")),
      button(messages.copy, noop, { className: "code-copy" }),
    ),
  );
}

/** 画面の部品の見本を作る。 */
export function createSamples(): { card: SelectionCard; samples: Sample[] } {
  const card = createSelectionCard(messages, noop, noop);
  return {
    card,
    samples: [
      { name: "Toolbar", content: toolbar() },
      { name: "Find", content: findBar() },
      { name: "Files", content: files() },
      { name: "Search results", content: results() },
      { name: "Comments", content: comments() },
      { name: "Dialogs and menu", content: dialogs() },
      { name: "Actions for a passage", content: selectionCard(card) },
      { name: "Document", content: markdown() },
    ],
  };
}
