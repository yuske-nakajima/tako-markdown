// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { readStep, Trail, type TrailHost } from "../src/web/pane/trail.js";

beforeEach(() => window.history.replaceState(null, "", "/pane"));

function setUp() {
  const reading = { path: "/a.md", top: 0 };
  const onReturn = vi.fn(async (..._: Parameters<TrailHost["onReturn"]>) => {});
  const trail = new Trail({ reading: () => reading, onReturn });
  trail.amend({ files: true });
  trail.move({ path: "/a.md" });
  return { trail, reading, onReturn };
}

async function back(): Promise<void> {
  const returned = new Promise((resolve) =>
    window.addEventListener("popstate", resolve, { once: true }),
  );
  window.history.back();
  await returned;
}

test("最初の文書は積まず、次の文書から積む", () => {
  const before = window.history.length;
  const { trail } = setUp();
  expect(window.history.length).toBe(before);
  trail.move({ path: "/b #1.md" });
  expect(window.history.length).toBe(before + 1);
  expect(readStep()).toEqual({ path: "/b #1.md", view: "list", files: true });
});

test("戻ると、離れたときの場所と位置を渡す", async () => {
  const { trail, reading, onReturn } = setUp();
  reading.top = 320;
  trail.move({ at: "#速さ" });
  reading.top = 900;
  trail.move({ path: "/b.md", at: "" });
  reading.path = "/b.md";
  await back();
  expect(onReturn.mock.lastCall?.[1]).toMatchObject({
    path: "/a.md",
    at: "#速さ",
  });
  expect(onReturn.mock.lastCall?.[3]).toBe(900);
  reading.path = "/a.md";
  await back();
  expect(onReturn.mock.lastCall?.[1]).toMatchObject({ path: "/a.md", at: "" });
  expect(onReturn.mock.lastCall?.[3]).toBe(320);
});

test("同じ場所と、検索の文字では、履歴を増やさない", async () => {
  const { trail, onReturn } = setUp();
  trail.move({ view: "favorites" });
  const { length } = window.history;
  trail.move({ view: "favorites" });
  trail.amend({ query: "速さ" });
  expect(window.history.length).toBe(length);
  expect(readStep().query).toBe("速さ");
  await back();
  expect(onReturn.mock.lastCall?.[1]).toMatchObject({
    view: "list",
    query: "",
  });
});

test("移り終える前に続けて戻っても、途中の場所の位置を変えない", async () => {
  const { trail, reading, onReturn } = setUp();
  trail.move({ at: "#x" });
  reading.top = 320;
  trail.move({ at: "#y" });
  reading.top = 900;
  onReturn.mockReturnValue(new Promise(() => {}));
  await back();
  await back();
  const returned = new Promise((resolve) =>
    window.addEventListener("popstate", resolve, { once: true }),
  );
  window.history.forward();
  await returned;
  expect(onReturn.mock.lastCall?.[1].at).toBe("#x");
  expect(onReturn.mock.lastCall?.[3]).toBe(320);
});

test("場所を別の文書に書き換えたら、前の文書の位置を使わない", async () => {
  const { trail, reading, onReturn } = setUp();
  reading.top = 500;
  trail.leave();
  trail.amend({ path: "/claude.md" });
  trail.move({ path: "/b.md" });
  await back();
  expect(onReturn.mock.lastCall?.[1].path).toBe("/claude.md");
  expect(onReturn.mock.lastCall?.[3]).toBeNull();
});

test("一覧だけを変えた履歴は、読んでいる場所が同じとみなす", async () => {
  const { trail, reading, onReturn } = setUp();
  reading.top = 900;
  trail.move({ files: false });
  await back();
  expect(onReturn.mock.lastCall?.[2]).toBe(false);
  trail.move({ path: "/b.md" });
  reading.path = "/b.md";
  trail.move({ path: "/a.md" });
  reading.path = "/a.md";
  reading.top = 0;
  const returned = new Promise((resolve) =>
    window.addEventListener("popstate", resolve, { once: true }),
  );
  window.history.go(-2);
  await returned;
  expect(onReturn.mock.lastCall?.slice(2)).toEqual([true, 900]);
});
