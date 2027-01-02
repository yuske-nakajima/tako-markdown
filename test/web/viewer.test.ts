// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { OpenedDocument } from "../../src/messages.js";
import { Viewer, type ViewerEvents } from "../../src/web/pane/viewer.js";

const file: OpenedDocument = {
  id: "a",
  name: "a.html",
  path: "/work/a.html",
  kind: "html",
  version: "v1",
};
const selected = { text: "B", lines: null, headings: [] };

it("操作の直後でない選択は受け取らず、前に選んだ文章を外す", async () => {
  vi.stubGlobal("navigator", { userActivation: { isActive: false } });
  const onSelect = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const viewer = new Viewer(container, {
    onSelect,
    onShown: vi.fn(),
  } as unknown as ViewerEvents);
  const shown = viewer.show(file);
  const source = container.querySelector("iframe")?.contentWindow;
  const send = (data: unknown) =>
    window.dispatchEvent(new MessageEvent("message", { data, source }));
  send({ type: "tako-markdown:ready", toc: false });
  await shown;
  onSelect.mockClear();
  send({ type: "tako-markdown:selection", selected });
  expect(onSelect.mock.calls).toEqual([[file, null]]);
});
