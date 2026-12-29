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
- 文書どうしのリンクは、ペインの中で開きます。ブラウザーの戻る・進むで、読んだ場所を行き来できます。目次、読みやすい幅、図の拡大、コードの色分けがあり、タスクリストのチェックはファイルに書き込みます
- ファイルをワークスペースに分けて並べます。一覧、フォルダー、お気に入りで見せ、並べ替え、すべてのファイルからの検索、文書の中の検索（⌘F / Ctrl+F）ができます。一覧から外しても、ファイルは消えません
- 文章を選んでコメントできます。コメントは文章が少し変わっても付いていき、画像も付けられます。Claude はスレッドに返事をします
- 文書ごとに 1 つの会話を持ちます。コメントと、コメントの欄の下に書いた文はその会話に届き、Claude が使ったツールと返事が欄に出ます。Claude が許可を待っているときは、ボタンで会話を開いて答えます。送り先は、tako で開いているセッションにも切り替えられます
- 文章を選んで「引用をコピー」を押すと、ファイルの場所、行、見出し、文章をコピーします。どの会話に貼っても、その箇所の話を始められます
- ターミナルの Claude Code や Codex にもレビューを頼めます。コメントの欄のメニューの「ほかの会話にレビューを頼む」が、手順と、つながったかを出します
- Claude が使うツールで、ファイルを足し、並べ、ワークスペースに振り分けます。振り分けの方針は、ワークスペースのメニューの「名前と振り分け」に書けます

## zatto から移る

次のコマンドが、[zatto](https://github.com/yuske-nakajima/zatto) のワークスペース、お気に入り、振り分け、コメントを写します。

```bash
npx @yuske-nakajima/tako-markdown import-zatto
```

zatto のデータは変わりません。もう一度行っても、すでに写したものは飛ばします。

## データと安全

一覧、コメント、画像は、このマシンの `~/.tako/data/markdown` に保存します。一覧は、変える前の内容を 20 回分まで `backups` に残します。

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
