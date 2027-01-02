import { expect, test, vi } from "vitest";
import { parseStep, Trail, type TrailHost } from "../src/web/pane/trail.js";

function setUp() {
  /** tako の履歴。 */
  const entries: (string | null)[] = [null];
  let now = 0;
  const reading = { path: "/a.md", top: 0 };
  const onReturn = vi.fn(async (..._: Parameters<TrailHost["onReturn"]>) => {});
  const trail = new Trail({
    write: (location, replace) => {
      if (replace) entries[now] = location;
      else {
        now += 1;
        entries.splice(now, entries.length, location);
      }
    },
    reading: () => reading,
    onReturn,
  });
  const go = async (count: number) => {
    now += count;
    trail.receive(entries[now] ?? null);
    await new Promise((resolve) => setTimeout(resolve));
  };
  const place = () => parseStep(entries[now] ?? "");
  trail.amend({ files: true });
  trail.move({ path: "/a.md" });
  return { trail, reading, onReturn, entries, go, place };
}

test("最初の文書は積まず、次の文書から積む", () => {
  const { trail, entries, place } = setUp();
  expect(entries).toHaveLength(1);
  trail.move({ path: "/b #1.md" });
  expect(entries).toHaveLength(2);
  expect(place()).toEqual({ path: "/b #1.md", view: "list", files: true });
});

test("戻ると、離れたときの場所と位置を渡す", async () => {
  const { trail, reading, onReturn, go } = setUp();
  reading.top = 320;
  trail.move({ at: "#速さ" });
  reading.top = 900;
  trail.move({ path: "/b.md", at: "" });
  reading.path = "/b.md";
  await go(-1);
  expect(onReturn.mock.lastCall?.[1]).toMatchObject({
    path: "/a.md",
    at: "#速さ",
  });
  expect(onReturn.mock.lastCall?.[3]).toBe(900);
  reading.path = "/a.md";
  await go(-1);
  expect(onReturn.mock.lastCall?.[1]).toMatchObject({ path: "/a.md", at: "" });
  expect(onReturn.mock.lastCall?.[3]).toBe(320);
});

test("同じ場所と、検索の文字では、履歴を増やさない", async () => {
  const { trail, onReturn, entries, go, place } = setUp();
  trail.move({ view: "favorites" });
  const { length } = entries;
  trail.move({ view: "favorites" });
  trail.amend({ query: "速さ" });
  expect(entries).toHaveLength(length);
  expect(place().query).toBe("速さ");
  await go(-1);
  expect(onReturn.mock.lastCall?.[1]).toMatchObject({
    view: "list",
    query: "",
  });
});

test("移り終える前に続けて戻っても、途中の場所の位置を変えない", async () => {
  const { trail, reading, onReturn, go } = setUp();
  trail.move({ at: "#x" });
  reading.top = 320;
  trail.move({ at: "#y" });
  reading.top = 900;
  onReturn.mockReturnValue(new Promise(() => {}));
  await go(-1);
  await go(-1);
  await go(1);
  expect(onReturn.mock.lastCall?.[1].at).toBe("#x");
  expect(onReturn.mock.lastCall?.[3]).toBe(320);
});

test("場所を別の文書に書き換えたら、前の文書の位置を使わない", async () => {
  const { trail, reading, onReturn, go } = setUp();
  reading.top = 500;
  trail.leave();
  trail.amend({ path: "/claude.md" });
  trail.move({ path: "/b.md" });
  await go(-1);
  expect(onReturn.mock.lastCall?.[1].path).toBe("/claude.md");
  expect(onReturn.mock.lastCall?.[3]).toBeNull();
});

test("一覧だけを変えた履歴は、読んでいる場所が同じとみなす", async () => {
  const { trail, reading, onReturn, go } = setUp();
  reading.top = 900;
  trail.move({ files: false });
  await go(-1);
  expect(onReturn.mock.lastCall?.[2]).toBe(false);
  trail.move({ path: "/b.md" });
  reading.path = "/b.md";
  trail.move({ path: "/a.md" });
  reading.path = "/a.md";
  reading.top = 0;
  await go(-2);
  expect(onReturn.mock.lastCall?.slice(2)).toEqual([true, 900]);
});

test("読み直したあとも、前の場所へ戻れる", () => {
  const { trail, entries, onReturn, reading } = setUp();
  trail.move({ path: "/b.md" });
  const [first, second] = entries as [string, string];
  const write = vi.fn();
  const reloaded = new Trail({ write, reading: () => reading, onReturn });
  reloaded.start(second);
  expect(reloaded.step.path).toBe("/b.md");
  reloaded.receive(second);
  expect(onReturn).not.toHaveBeenCalled();
  reloaded.receive(first);
  expect(onReturn.mock.lastCall?.[1].path).toBe("/a.md");
  expect(onReturn.mock.lastCall?.[2]).toBe(true);
  expect(write).not.toHaveBeenCalled();
});

test("場所を書いていない履歴に来たら、今の場所を書く", async () => {
  const { onReturn, entries, go, place } = setUp();
  entries[0] = null;
  await go(0);
  expect(onReturn).not.toHaveBeenCalled();
  expect(place().path).toBe("/a.md");
});

test("長すぎる場所は、検索の文字、文書の中の場所の順に落とす", () => {
  const { trail, place } = setUp();
  trail.move({ path: "/100% & +1.md", at: "#速さ" });
  trail.amend({ query: "速".repeat(500) });
  expect(place()).toMatchObject({ path: "/100% & +1.md", at: "#速さ" });
  expect(place().query).toBeUndefined();
  trail.move({ at: `#${"速".repeat(500)}` });
  expect(place().path).toBe("/100% & +1.md");
  expect(place().at).toBeUndefined();
});

test("Claude が開いた場所の印を、読み直しても戻っても保つ", async () => {
  const { trail, entries, onReturn, go, place } = setUp();
  trail.amend({ path: "/claude.md", pointed: true });
  expect(place().pointed).toBe(true);
  const reloaded = new Trail({
    write: vi.fn(),
    reading: () => null,
    onReturn,
  });
  reloaded.start(entries[0] ?? "");
  expect(reloaded.step.pointed).toBe(true);
  trail.move({ path: "/b.md", pointed: false });
  expect(place().pointed).toBeUndefined();
  await go(-1);
  expect(onReturn.mock.lastCall?.[1].pointed).toBe(true);
  await go(1);
  expect(onReturn.mock.lastCall?.[1].pointed).toBe(false);
});

test("同じ場所を利用者が開いたら、印だけを消す", () => {
  const { trail, entries, place } = setUp();
  trail.amend({ pointed: true });
  const { length } = entries;
  trail.move({ path: "/a.md", pointed: false });
  expect(entries).toHaveLength(length);
  expect(place().pointed).toBeUndefined();
});
