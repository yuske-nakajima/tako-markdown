# tako-markdown

[日本語](./README.ja.md)

A plugin for [tako](https://github.com/yuske-nakajima/tako), a local app that runs Claude sessions and adds views to them.

## Install

```bash
npx @yuske-nakajima/tako plugin add https://github.com/yuske-nakajima/tako-markdown.git
```

## What it adds

- The "Markdown" pane shows Markdown and HTML files. It draws tables, task lists, and Mermaid diagrams, follows tako's light or dark theme, and reloads when a file changes. The pane does not open on Windows
- Claude can open a file there and light up a line, a heading, or a quoted passage. Ask, for example, "Show me docs/plan.md and point at the part about the release"
- Links between documents open in the pane
- The `show_message` tool shows a message in the conversation

Documents are untrusted input. They are shown in a frame without an origin, so scripts in an HTML file cannot use the plugin, and scripts in a Markdown file do not run. A document can use images, videos, styles, scripts, and fonts only from its own directory and below, but cannot fetch data files such as JSON there. It can load files from the web.

## Develop

```bash
mise install
pnpm install
pnpm run dev:plugin
npx @yuske-nakajima/tako plugin link .dev-plugin
```

`dev:plugin` builds the plugin and writes a copy that runs your local build. After a change, run it again and restart tako.
See [docs/releasing.md](./docs/releasing.md) (Japanese) for releases.

This is not an official Anthropic product and is not affiliated with Anthropic.

## License

[MIT](./LICENSE)
