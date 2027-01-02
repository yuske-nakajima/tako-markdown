// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import type { ConversationView } from "../../src/chat.js";
import type { OpenedDocument } from "../../src/messages.js";
import { Conversation } from "../../src/web/pane/conversation.js";

const file: OpenedDocument = {
  id: "a",
  name: "a.md",
  path: "/work/a.md",
  kind: "markdown",
  version: "v1",
};
let view: ConversationView;
vi.stubGlobal(
  "fetch",
  vi.fn(async () => Response.json(view)),
);
let conversation: Conversation;
const opener = () => conversation.status.querySelector("button");

beforeEach(async () => {
  view = { session: "s1", state: "working", folder: "/work" };
  conversation = new Conversation({
    notice: vi.fn(),
    fail: vi.fn(),
    onFolder: vi.fn(),
  });
  await conversation.show(file);
});

it("様子が同じなら、会話を開くボタンを作り直さない", async () => {
  const before = opener();
  expect(before).not.toBeNull();
  await conversation.refresh();
  expect(opener()).toBe(before);
});

it("様子が変わったら描き直す", async () => {
  const before = conversation.status.textContent;
  view = { ...view, state: "waiting" };
  await conversation.refresh();
  expect(conversation.status.textContent).not.toBe(before);
  expect(conversation.status.dataset.state).toBe("waiting");
});
