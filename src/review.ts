import path from "node:path";
import { parseArgs } from "node:util";
import {
  agentAuthor,
  cliCommand,
  describeThread,
  describeUnlinked,
  RELINK_GUIDE,
} from "./agent.js";
import { CommentStore, findUnlinked, requireFile } from "./comment-store.js";
import type { Thread } from "./comments.js";
import { dataDirectory } from "./data-directory.js";
import { documentKey } from "./document-text.js";
import { documentKind } from "./documents.js";
import { collectImages } from "./reply.js";
import { watchPath } from "./shared-file.js";

export const REVIEW_USAGE = `使い方:
  tako-markdown review <file> [--session <id>] [--once | --brief]
  tako-markdown review reply <thread-id> <本文> [--attach <画像>]... [--quote <文章>] [--session <id>]
  tako-markdown review relink <thread-id> (--quote <文章> | --detach)

<file> への利用者のコメントを待ち、書かれるたびに 1 行の JSON で出します。利用者がレビューを終えるか、ほかの会話が同じ文書を待ち始めると終わります。
返事のないコメントは、起動し直すともう一度出します。
  --once    最初に届いた分を読みやすい形で出して終わる
  --brief   スレッドの ID と、コメントの初めだけを出す
Claude Code と Codex では、--session を省くと会話の ID を使います。`;

/** 編集が続く間は判定せず、書き終わってから文章を探せるかを確かめる。 */
const EDIT_SETTLE_MS = 3_000;
const BRIEF_LENGTH = 120;

interface Report {
  event: "comment" | "unlinked" | "finished" | "replaced";
  threads: Thread[];
}

function brief(file: string, { event, threads }: Report) {
  const base = { event, file: path.basename(file) };
  if (event === "finished") return { ...base, openThreads: threads.length };
  if (event === "replaced")
    return {
      ...base,
      next: "Another conversation now waits for comments on this document. The user has not finished the review.",
    };
  if (event === "unlinked")
    return {
      ...base,
      threadIds: threads.map(({ id }) => id),
      next: "Move these threads with relink_comment_threads. If you deleted the text, reply to say so.",
    };
  const [thread] = threads;
  const latest = thread?.comments.at(-1);
  const text = latest?.body.replace(/\s+/g, " ").trim() ?? "";
  return {
    ...base,
    threadId: thread?.id,
    comment:
      text.length > BRIEF_LENGTH ? `${text.slice(0, BRIEF_LENGTH)}…` : text,
    ...(latest?.attachments ? { images: latest.attachments.length } : {}),
    next: "Read the thread with get_comment_thread, then answer with reply_comment_thread.",
  };
}

function readable(file: string, reports: Report[]): string {
  const lines: string[] = [];
  for (const { event, threads } of reports) {
    lines.push(
      event === "finished"
        ? `利用者がレビューを終えました。未解決のスレッドは ${threads.length} 件です: ${file}`
        : event === "replaced"
          ? `ほかの会話がこの文書のコメントを待ち始めたので、待つのをやめました。レビューは終わっていません: ${file}`
          : event === "unlinked"
            ? `コメントした文章を探せなくなりました: ${file}`
            : `利用者のコメント: ${file}`,
    );
    for (const { id, anchor, comments } of threads) {
      lines.push(
        `[thread ${id}]`,
        anchor
          ? `対象の文章: ${JSON.stringify(anchor.exact)}`
          : "対象: 文書の全体",
      );
      for (const { author, body, attachments = [] } of comments)
        lines.push(
          `- ${author.kind === "user" ? "利用者" : "エージェント"}: ${body}`,
          ...attachments.map((image) => `  画像: ${image.path}`),
        );
    }
    lines.push("");
  }
  const cli = cliCommand();
  lines.push(
    `返事: ${cli} review reply <thread-id> '<本文>'`,
    `付け直し: ${cli} review relink <thread-id> --quote '<文書に 1 回だけ出てくる文章>'`,
  );
  return lines.join("\n");
}

/** 利用者のコメントを待ち、届くたびに print に渡す。レビューが終わるか、once で 1 度届くと終わる。 */
export async function followReview(
  store: CommentStore,
  file: string,
  options: {
    session: string;
    once?: boolean;
    settle?: number;
    signal?: AbortSignal;
    print(reports: Report[]): void;
    onStart?(): void;
  },
): Promise<void> {
  await requireFile(file);
  const client = agentAuthor().client;
  const key = await documentKey(file);
  const review = await store.startReview(file, options.session, client);
  /** 渡し終えたコメントの id。 */
  const sent = new Set<string>();
  /** 付け直すまで、同じスレッドを繰り返し知らせない。 */
  let unlinked = new Set<string>();
  let checkLinks = true;

  const collect = async (): Promise<Report[]> => {
    const { threads: all, reviews } = await store.read();
    const threads = all.filter((thread) => thread.path === key);
    const reports: Report[] = [];
    const taken = new Map<string, string>();
    for (const thread of threads) {
      const last = thread.comments.at(-1);
      if (thread.resolved || last?.author.kind !== "user" || sent.has(last.id))
        continue;
      sent.add(last.id);
      taken.set(thread.id, last.id);
      reports.push({ event: "comment", threads: [thread] });
    }
    if (taken.size > 0) await store.deliver(taken);
    if (checkLinks) {
      checkLinks = false;
      const lost = await findUnlinked(threads);
      const added = lost.filter(({ id }) => !unlinked.has(id));
      unlinked = new Set(lost.map(({ id }) => id));
      if (added.length > 0) reports.push({ event: "unlinked", threads: added });
    }
    if (!reviews.some(({ id }) => id === review.id))
      reports.push(
        (await store.wasReplaced(review.id))
          ? { event: "replaced", threads: [] }
          : {
              event: "finished",
              threads: threads.filter(({ resolved }) => !resolved),
            },
      );
    return reports;
  };

  let stops: Array<() => void> = [];
  let timer: NodeJS.Timeout | undefined;
  options.onStart?.();
  try {
    await new Promise<void>((resolve, reject) => {
      // 待ち始めるまでの間に届いた合図は、event では知らされない
      if (options.signal?.aborted) return resolve();
      let running = Promise.resolve();
      let ended = false;
      const held: Report[] = [];
      const check = () => {
        running = running
          .then(async () => {
            if (ended) return;
            const reports = await collect();
            // 1 度だけ出すときは、文章が外れた知らせだけでは終わらず、コメントに添える
            if (
              options.once &&
              reports.every(({ event }) => event === "unlinked")
            ) {
              held.push(...reports);
              return;
            }
            if (reports.length === 0) return;
            options.print([...reports, ...held.splice(0)]);
            if (
              options.once ||
              reports.some(
                ({ event }) => event === "finished" || event === "replaced",
              )
            ) {
              ended = true;
              resolve();
            }
          })
          .catch(reject);
      };
      stops = [
        store.watch(check),
        watchPath(key, () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            checkLinks = true;
            check();
          }, options.settle ?? EDIT_SETTLE_MS);
        }),
      ];
      options.signal?.addEventListener("abort", () => {
        ended = true;
        resolve();
      });
      check();
    });
  } finally {
    clearTimeout(timer);
    for (const stop of stops) stop();
    await store.finishReview(review.id);
  }
}

const VALUED = /^--(?:session|attach|quote)$/;
/** オプションの形をした引数。空白を含むものは、- で始まる文とみなす。 */
const OPTION = /^--?[a-z][\w-]*(?:=[\s\S]*)?$/i;

/** 返事や引用が - で始まっていても、オプションと取り違えないように並べ直す。 */
export function separateArguments(argv: string[]): string[] {
  const options: string[] = [];
  const positionals: string[] = [];
  const rest = [...argv];
  for (let item = rest.shift(); item !== undefined; item = rest.shift()) {
    if (item === "--") {
      positionals.push(...rest);
      break;
    }
    if (VALUED.test(item) && rest.length > 0)
      options.push(`${item}=${rest.shift()}`);
    else if (OPTION.test(item)) options.push(item);
    else positionals.push(item);
  }
  return [...options, "--", ...positionals];
}

/** @throws 引数が違うか、操作を断られたとき */
export async function runReview(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: separateArguments(argv),
    allowPositionals: true,
    options: {
      session: { type: "string" },
      once: { type: "boolean" },
      brief: { type: "boolean" },
      attach: { type: "string", multiple: true },
      quote: { type: "string" },
      detach: { type: "boolean" },
    },
  });
  const store = new CommentStore(dataDirectory());
  const author = agentAuthor(process.env, values.session);
  const [first, id, body, ...extra] = positionals;
  const used = (names: Array<keyof typeof values>) =>
    Object.keys(values).every((name) =>
      names.includes(name as keyof typeof values),
    );

  if (first === "reply" && id && body && extra.length === 0) {
    if (!used(["session", "attach", "quote"])) throw new Error(REVIEW_USAGE);
    const reply = await collectImages(body, values.attach);
    const thread = await store.reply(
      id,
      author,
      reply.body,
      reply.uploads,
      values.quote,
    );
    console.log(
      JSON.stringify({
        replied: id,
        unlinked: describeUnlinked(
          await findUnlinked(await store.list(thread.path)),
        ),
      }),
    );
    return;
  }
  if (first === "relink" && id && body === undefined) {
    if (
      !used(["quote", "detach"]) ||
      (values.quote === undefined) === !values.detach
    )
      throw new Error(REVIEW_USAGE);
    if (values.quote === undefined) await store.detach(id);
    else await store.relink(id, values.quote);
    console.log(JSON.stringify({ relinked: id }));
    return;
  }
  if (
    !first ||
    positionals.length > 1 ||
    !used(["session", "once", "brief"]) ||
    (values.once && values.brief)
  )
    throw new Error(REVIEW_USAGE);
  const file = path.resolve(first);
  if (!documentKind(file))
    throw new Error("Markdown か HTML のファイルを指定してください");
  if (!author.session)
    throw new Error("--session で会話の ID を指定してください");
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => stop.abort());
  await followReview(store, file, {
    session: author.session,
    once: values.once,
    signal: stop.signal,
    onStart: () => console.error(`コメントを待っています: ${file}`),
    print: (reports) => {
      if (values.once) console.log(readable(file, reports));
      else
        for (const report of reports)
          console.log(
            JSON.stringify(
              values.brief
                ? brief(file, report)
                : {
                    event: report.event,
                    file,
                    threads: report.threads.map(describeThread),
                    hint: RELINK_GUIDE,
                  },
            ),
          );
    },
  });
}
