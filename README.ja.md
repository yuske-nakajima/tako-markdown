# tako-markdown

[English](./README.md)

[tako](https://github.com/yuske-nakajima/tako) のプラグインです。tako は、Claude のセッションを動かし、画面を足していく手元のアプリです。

## 入れ方

```bash
npx @yuske-nakajima/tako plugin add https://github.com/yuske-nakajima/tako-markdown.git
```

## 増えるもの

- ペイン「Markdown」が、Markdown と HTML のファイルを表示します。表、タスクリスト、Mermaid の図を描き、tako の明暗に合わせ、ファイルが変わると読み直します。Windows では開きません
- Claude がそこでファイルを開き、行、見出し、引用した文章を光らせます。たとえば「docs/plan.md を見せて、リリースの部分を指して」と頼みます
- 文書どうしのリンクは、ペインの中で開きます
- ツール `show_message` が、会話の中に文を出します

文書は信頼できない入力として扱います。オリジンを持たない枠で表示するので、HTML のスクリプトはプラグインの操作を呼べません。Markdown のスクリプトは動きません。文書が使えるのは、文書のディレクトリーとその下にある画像、動画、スタイル、スクリプト、フォントだけで、JSON などのデータのファイルは読めません。Web のファイルは読み込みます。

## 開発

```bash
mise install
pnpm install
pnpm run dev:plugin
npx @yuske-nakajima/tako plugin link .dev-plugin
```

`dev:plugin` は、手元のビルドを動かす写しを作ります。変更したら、もう一度実行して tako を起動し直します。
公開の手順は [docs/releasing.md](./docs/releasing.md) にあります。

Anthropic の公式製品ではなく、Anthropic の提携製品でもありません。

## ライセンス

[MIT](./LICENSE)
