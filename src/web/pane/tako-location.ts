import { isTakoOrigin } from "@yuske-nakajima/tako-plugin-kit";

/** 最初の場所を待つ時間（ミリ秒）。この仕組みのない版の tako は答えない。 */
const ANSWER_TIMEOUT_MS = 1000;

/** tako の知らせが届いたオリジン。ペインの場所は、ここにだけ送る。 */
let takoOrigin: string | null = null;

/**
 * tako の URL に書かれた、ペインの場所を受け取る。
 * 最初に 1 回届き、そのあとは、戻る・進むで場所が変わるたびに届く。
 * @returns 最初の場所が届くか、待つ時間が過ぎたら終わる。枠の外で開いたときは待たない
 */
export function listenTakoLocation(
  callback: (location: string | null) => void,
): Promise<void> {
  if (window.parent === window) return Promise.resolve();
  return new Promise((resolve) => {
    window.addEventListener("message", ({ source, origin, data }) => {
      if (source !== window.parent || !isTakoOrigin(origin)) return;
      if (data?.type !== "tako:location" || data.version !== 1) return;
      takoOrigin = origin;
      callback(typeof data.location === "string" ? data.location : null);
      resolve();
    });
    setTimeout(resolve, ANSWER_TIMEOUT_MS);
    // 送り先のオリジンはまだわからない。中身は合図だけで、知られて困るものを含まない
    window.parent.postMessage({ type: "tako:location-request" }, "*");
  });
}

/** ペインの場所を tako の URL に書く。replace なら履歴を増やさない。 */
export function setTakoLocation(location: string, replace: boolean): void {
  if (takoOrigin === null) return;
  window.parent.postMessage(
    { type: "tako:locate", version: 1, location, replace },
    takoOrigin,
  );
}
