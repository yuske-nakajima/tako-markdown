import type { FromDocument } from "../../messages.js";

export interface Tasks {
  /** 書き戻しの結果を受け取る。書けなかったときは null。 */
  saved(revision: string | null): void;
}

/** チェックを押すと、元のファイルへの書き戻しをペインに頼む。前の書き戻しが終わるまで、次は待たせる。 */
export function setUpTasks(send: (message: FromDocument) => void): Tasks {
  const article = document.querySelector<HTMLElement>("article[data-revision]");
  let revision = article?.dataset.revision;
  if (!article || revision === undefined) return { saved: () => {} };
  const waiting: HTMLInputElement[] = [];
  const request = () => {
    const [box] = waiting;
    if (box && revision !== undefined)
      send({
        type: "tako-markdown:task",
        index: Number(box.dataset.task),
        checked: box.checked,
        revision,
      });
  };
  for (const box of article.querySelectorAll<HTMLInputElement>(
    "input[data-task]",
  )) {
    box.disabled = false;
    box.addEventListener("change", () => {
      waiting.push(box);
      if (waiting.length === 1) request();
    });
  }
  return {
    saved(next) {
      const box = waiting.shift();
      if (next === null) {
        // ファイルと違う見た目を残さないよう、押す前に戻す
        for (const item of [box, ...waiting.splice(0)])
          if (item) item.checked = !item.checked;
        return;
      }
      revision = next;
      request();
    },
  };
}
