// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import type { OpenedDocument } from "../../src/messages.js";
import { Viewer, type ViewerEvents } from "../../src/web/pane/viewer.js";

const fileOf = (kind: OpenedDocument["kind"]): OpenedDocument => ({
  id: "a",
  name: "a",
  path: "/work/a",
  kind,
  version: "v1",
});
const selected = { text: "B", lines: null, headings: [] };
const userActivation = { isActive: false };
vi.stubGlobal("navigator", { userActivation });
const onSelect = vi.fn();

/** 文書を出し、文書の枠になりすまして知らせを送る関数を返す。 */
async function open(kind: OpenedDocument["kind"]) {
  const container = document.createElement("div");
  document.body.append(container);
  const viewer = new Viewer(container, {
    onSelect,
    onShown: vi.fn(),
  } as unknown as ViewerEvents);
  const file = fileOf(kind);
  const shown = viewer.show(file);
  const frame = container.querySelector("iframe");
  const send = (data: unknown) =>
    window.dispatchEvent(
      new MessageEvent("message", { data, source: frame?.contentWindow }),
    );
  send({ type: "tako-markdown:ready", toc: false });
  await shown;
  const key = new URL(frame?.src ?? "").hash.slice(1);
  const select = (key: string) =>
    send({ type: "tako-markdown:selection", selected, key });
  return { file, frame, key, select };
}

beforeEach(() => {
  userActivation.isActive = false;
  onSelect.mockClear();
});

it("HTML の文書では、操作の直後でない選択は受け取らず、前に選んだ文章を外す", async () => {
  const { file, frame, key, select } = await open("html");
  frame?.focus();
  select(key);
  expect(onSelect).toHaveBeenLastCalledWith(file, null);
  userActivation.isActive = true;
  select(key);
  expect(onSelect).toHaveBeenLastCalledWith(file, selected);
});

it("HTML の文書では、ペインを操作した直後の選択を受け取らない", async () => {
  const { file, key, select } = await open("html");
  const button = document.body.appendChild(document.createElement("button"));
  button.focus();
  userActivation.isActive = true;
  select(key);
  expect(onSelect).toHaveBeenLastCalledWith(file, null);
});

it("Markdown では、操作から時間がたっていても選択を受け取る", async () => {
  const { file, key, select } = await open("markdown");
  expect(key).not.toBe("");
  select(key);
  expect(onSelect).toHaveBeenLastCalledWith(file, selected);
});

it("Markdown の枠が別のページへ移っていたら、操作の直後でも選択を受け取らない", async () => {
  const { file, select } = await open("markdown");
  userActivation.isActive = true;
  select("");
  expect(onSelect).toHaveBeenLastCalledWith(file, null);
});

it("合言葉を、枠ごとに変える", async () => {
  const first = await open("markdown");
  const second = await open("markdown");
  expect(second.key).not.toBe(first.key);
});
