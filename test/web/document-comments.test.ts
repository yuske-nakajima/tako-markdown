// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import type { FromDocument } from "../../src/messages.js";
import { setUpComments } from "../../src/web/document/comments.js";
import { messages } from "../../src/web/language.js";

const send = vi.fn<(message: FromDocument) => void>();
const reported = () =>
  send.mock.calls.flatMap(([message]) =>
    message.type === "tako-markdown:selection" ? [message.selected] : [],
  );

function select(text: string): void {
  const node = [...document.querySelectorAll("p")].find(
    ({ textContent }) => textContent === text,
  );
  if (!node) throw new Error(text);
  document.getSelection()?.selectAllChildren(node);
  // jsdom は、選択の知らせを少しあとに送る
  vi.advanceTimersByTime(1);
}

vi.useFakeTimers();
// jsdom は、範囲の大きさを測れない
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
setUpComments(messages, send, "key");

beforeEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.innerHTML =
    "<article data-lines><h1>Plan</h1><p>First</p><p>Second</p></article>";
  vi.runAllTimers();
  send.mockClear();
});

it("選び終わるのを待って、1 度だけ知らせる", () => {
  select("First");
  expect(reported()).toEqual([]);
  select("Second");
  vi.runAllTimers();
  expect(reported()).toEqual([
    expect.objectContaining({ text: "Second", headings: ["Plan"] }),
  ]);
});

it("待っている間にほかの画面へ移っても、選んだ文章を知らせる", () => {
  select("First");
  window.dispatchEvent(new Event("blur"));
  vi.runAllTimers();
  expect(reported()).toEqual([expect.objectContaining({ text: "First" })]);
});

it("選択を外したら、外したことを知らせる", () => {
  select("First");
  vi.runAllTimers();
  document.getSelection()?.removeAllRanges();
  vi.runAllTimers();
  expect(reported().at(-1)).toBeNull();
});

it("同じ文章を選び直したら、もう 1 度知らせる", () => {
  select("First");
  vi.runAllTimers();
  window.dispatchEvent(new Event("pointerdown"));
  document.getSelection()?.removeAllRanges();
  vi.advanceTimersByTime(1);
  select("First");
  window.dispatchEvent(new Event("pointerup"));
  vi.runAllTimers();
  expect(reported()).toEqual([
    expect.objectContaining({ text: "First" }),
    null,
    expect.objectContaining({ text: "First" }),
  ]);
});
