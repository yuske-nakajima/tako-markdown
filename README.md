# tako-markdown

[日本語](./README.ja.md)

A plugin for [tako](https://github.com/yuske-nakajima/tako), a local app that runs Claude sessions and adds views to them.

## Install

```bash
npx @yuske-nakajima/tako plugin add https://github.com/yuske-nakajima/tako-markdown.git
```

It needs tako 0.13.0 or later. The pane does not open on Windows.

## What it adds

- The "Markdown" tab at the top of tako shows Markdown and HTML files. It draws tables, task lists, and Mermaid diagrams, follows tako's light or dark theme, and reloads when a file changes
- Claude can open a file there and light up a line, a heading, or a quoted passage. Ask, for example, "Show me docs/plan.md and point at the part about the release"
- Links between documents open in the pane, and the browser's back and forward buttons move between the places you have read. There is a table of contents, a readable width, zoom for diagrams, and code highlighting. Checking a task list item writes to the file
- Files are organized into workspaces and shown as a list, as folders, or as favorites. You can reorder them, search all of them, and find text in a document (⌘F / Ctrl+F). Removing a file from a list does not delete it
- Select a passage to comment on it. Comments follow the passage through small edits and can carry images. Claude answers in the thread
- Comments go to a conversation kept for each document. When Claude is waiting for your permission there, a button opens the conversation so you can answer. The conversation starts in the document's git repository, or in its folder outside one, and asks you first when the folder is new
- Open a document or select a passage, and a chip appears above the message box of tako's chat. The place goes along with the message you send: the file's path, and for a passage also the lines, the heading, and the text. Places that Claude opens are not attached
- Select a passage and press "For Claude" to copy the same place with a mark that any Claude session, such as one in your terminal, can read
- Claude Code or Codex in a terminal can review with you too. "Ask another conversation to review" in the comment menu shows the steps and whether it is connected
- Claude has tools to add files, order them, and route them to workspaces. Write your routing guide under "Name and routing" in the workspace menu

## Move from zatto

This command copies the workspaces, favorites, routing, and comments of [zatto](https://github.com/yuske-nakajima/zatto).

```bash
npx @yuske-nakajima/tako-markdown import-zatto
```

The zatto data stays as it is. If you run it again, anything already copied is skipped.

## Data and safety

Lists, comments, and images are stored on this machine in `~/.tako/data/markdown`. The last 20 versions of the lists are kept in `backups`.

Documents are untrusted input. They are shown in a frame without an origin, so scripts in an HTML file cannot use the plugin, and scripts in a Markdown file do not run. A document can use images, videos, styles, scripts, and fonts only from its own directory and below, but cannot fetch data files such as JSON there. It can load files from the web.

## Develop

```bash
mise install
pnpm install
pnpm run dev:plugin
npx @yuske-nakajima/tako plugin link .dev-plugin
```

`dev:plugin` builds the plugin and writes a copy that runs your local build. After a change, run it again and restart tako.
`pnpm run dev:catalog` shows samples of the UI parts at `http://127.0.0.1:6403`.
See [docs/releasing.md](./docs/releasing.md) (Japanese) for releases.

This is not an official Anthropic product and is not affiliated with Anthropic.

## License

[MIT](./LICENSE)
