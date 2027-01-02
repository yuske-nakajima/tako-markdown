import {
  reportTakoViewing,
  type TakoSelection,
} from "@yuske-nakajima/tako-plugin-kit";
import type { OpenedDocument } from "../../messages.js";
import type { Selected } from "../../quote.js";
import { selectionOf } from "./reference.js";

/**
 * 利用者が開いた文書か選んだ文章を、tako のチャットに知らせる。
 * tako は、送るか外した内容と違うものが届くと札を出す。そのため、添える内容は、利用者が選んだときにだけ変える。
 */
export class Viewing {
  #attached: TakoSelection | null = null;
  /** 添えている文章のある文書。文書の全体か、何も添えていなければ null。 */
  #passage: OpenedDocument | null = null;
  #document: OpenedDocument | null = null;
  #isPointed = false;
  /** 利用者の文書の、会話を始めたことのあるフォルダー。 */
  #folder: string | null = null;
  /** 最後に届いた、出している文書か出そうとしている文書のフォルダー。 */
  #latest: { path: string; folder: string | null } | null = null;
  #reported = "";

  /** @param onWork 利用者が、出している文書の中を使ったとき */
  constructor(private readonly onWork: (path: string) => void) {}

  /** 出している文書が、Claude が開いたままのものか。 */
  get isPointed(): boolean {
    return this.#isPointed;
  }

  /** @param pointed 利用者が選んでいない文書か */
  open(
    document: OpenedDocument,
    { pointed, byClaude }: { pointed: boolean; byClaude: boolean },
  ): void {
    const isNew = this.#document?.path !== document.path;
    this.#document = document;
    this.#isPointed = pointed;
    if (
      this.#passage?.path === document.path &&
      this.#passage.version !== document.version
    )
      this.#attach(null);
    // 利用者が開いている途中の文書を Claude が指すと、Claude の操作として出る
    if (!byClaude || (isNew && !pointed))
      this.#attach(pointed ? null : selectionOf(document, null));
    this.#send();
  }

  /** 利用者が文章を選んだか、選択を外した。 */
  select(document: OpenedDocument, selected: Selected | null): void {
    if (selected) {
      this.#attach(selectionOf(document, selected), document);
      this.#claim(document);
    }
    // 文書に戻すと、外した文書の札がまた出る
    else if (this.#passage?.path === document.path) this.#attach(null);
    this.#send();
  }

  /** 利用者が、出している文書の中を移った。 */
  work(): void {
    const document = this.#document;
    if (!document || !this.#isPointed) return;
    this.#attach(selectionOf(document, null));
    this.#claim(document);
    this.#send();
  }

  /**
   * 文書の、会話を始めたことのあるフォルダー。ほかの場所は、利用者が確かめるまで、会話を始める先として勧めない。
   * Claude が開いた文書のものは、利用者が使うまで知らせない。
   */
  setFolder(path: string, folder: string | null): void {
    this.#latest = { path, folder };
    this.#send();
  }

  #attach(
    selection: TakoSelection | null,
    passage: OpenedDocument | null = null,
  ): void {
    this.#attached = selection;
    this.#passage = passage;
  }

  #claim(document: OpenedDocument): void {
    if (this.#document?.path !== document.path) return;
    this.#isPointed = false;
    this.onWork(document.path);
  }

  #send(): void {
    if (
      this.#latest &&
      !this.#isPointed &&
      this.#latest.path === this.#document?.path
    )
      this.#folder = this.#latest.folder;
    const viewing = { cwd: this.#folder, selection: this.#attached };
    const reported = JSON.stringify(viewing);
    if (reported === this.#reported) return;
    this.#reported = reported;
    reportTakoViewing(viewing);
  }
}
