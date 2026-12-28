import { isTakoOrigin } from "@yuske-nakajima/tako-plugin-kit";

const ANSWER_TIMEOUT_MS = 5000;

/** tako:init が届いたオリジン。文は、ここにだけ送る。 */
let takoOrigin: string | null = null;
window.addEventListener("message", (event) => {
  if (
    event.source === window.parent &&
    isTakoOrigin(event.origin) &&
    event.data?.type === "tako:init"
  )
    takoOrigin = event.origin;
});

let nextId = 1;

/**
 * tako で開いているセッションの会話へ、利用者の発言として文を送る。
 * 利用者が操作した直後の数秒だけ送れる。
 * @returns 送れたか。この仕組みのない版の tako は答えないので、待ってから false になる
 */
export function sendTakoMessage(text: string): Promise<boolean> {
  const origin = takoOrigin;
  if (origin === null) return Promise.resolve(false);
  const id = `${Date.now()}:${nextId}`;
  nextId += 1;
  return new Promise((resolve) => {
    const done = (sent: boolean) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(sent);
    };
    const onMessage = ({ source, origin: from, data }: MessageEvent) => {
      if (
        source === window.parent &&
        from === origin &&
        data?.type === "tako:message-result" &&
        data.id === id
      )
        done(data.sent === true);
    };
    const timer = setTimeout(() => done(false), ANSWER_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    window.parent.postMessage(
      { type: "tako:message", version: 1, id, text },
      origin,
    );
  });
}
