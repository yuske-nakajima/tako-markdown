// @vitest-environment jsdom
import type { TakoViewing } from "@yuske-nakajima/tako-plugin-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenedDocument } from "../../src/messages.js";

const report = vi.fn<(viewing: TakoViewing) => void>();
vi.mock("@yuske-nakajima/tako-plugin-kit", async (load) => ({
  ...(await load<object>()),
  reportTakoViewing: (viewing: TakoViewing) => report(viewing),
}));
const { Viewing } = await import("../../src/web/pane/viewing.js");

const fileOf = (name: string, version = "v1"): OpenedDocument => ({
  id: name,
  name,
  path: `/work/${name}`,
  kind: "markdown",
  version,
});
const a = fileOf("a.md");
const b = fileOf("b.md");
const passage = {
  text: "文",
  lines: { start: 3, end: 3 },
  headings: [],
};
const onWork = vi.fn<(path: string) => void>();
let viewing: InstanceType<typeof Viewing>;
const label = () => report.mock.lastCall?.[0].selection?.label ?? null;

beforeEach(() => {
  report.mockClear();
  onWork.mockClear();
  viewing = new Viewing(onWork);
});

const byUser = { pointed: false, byClaude: false };
const byClaude = { pointed: true, byClaude: true };

describe("文書を開いたとき", () => {
  it("利用者が開いた文書を添える", () => {
    viewing.open(a, byUser);
    expect(label()).toBe("a.md");
  });

  it("Claude が開いても、添えるものを変えない", () => {
    viewing.open(b, byClaude);
    expect(label()).toBeNull();
    viewing.open(a, byUser);
    viewing.select(a, passage);
    report.mockClear();
    viewing.open(b, byClaude);
    expect(report).not.toHaveBeenCalled();
    viewing.open(a, byClaude);
    expect(report).not.toHaveBeenCalled();
  });

  it("利用者が開いている文書の中を Claude が指しても、選んだ文章を外さない", () => {
    viewing.open(a, byUser);
    viewing.select(a, passage);
    report.mockClear();
    viewing.open(a, { pointed: false, byClaude: true });
    expect(report).not.toHaveBeenCalled();
    expect(viewing.isPointed).toBe(false);
  });

  it("利用者が開いている途中の文書を Claude が指したら、文書を添える", () => {
    viewing.open(b, byUser);
    viewing.open(a, { pointed: false, byClaude: true });
    expect(label()).toBe("a.md");
  });

  it("Claude が開いた場所に戻ったら、何も添えない", () => {
    viewing.open(a, byUser);
    viewing.open(b, { pointed: true, byClaude: false });
    expect(label()).toBeNull();
    expect(viewing.isPointed).toBe(true);
  });
});

describe("文章を選んだとき", () => {
  it("選んだ文章を添え、外すと、文書にも戻さない", () => {
    viewing.open(a, byUser);
    viewing.select(a, passage);
    expect(label()).toBe("a.md Line 3");
    viewing.select(a, null);
    expect(label()).toBeNull();
  });

  it("文章を選んでいなければ、外す知らせで文書を外さない", () => {
    viewing.open(a, byUser);
    viewing.select(a, null);
    expect(label()).toBe("a.md");
  });

  it("別の文書で外しても、選んだ文章を残す", () => {
    viewing.open(a, byUser);
    viewing.select(a, passage);
    viewing.open(b, byClaude);
    viewing.select(b, null);
    expect(label()).toBe("a.md Line 3");
  });

  it("Claude が開いた文書でも、選んだら利用者の場所にする", () => {
    viewing.open(a, byClaude);
    viewing.select(a, passage);
    expect(label()).toBe("a.md Line 3");
    expect(viewing.isPointed).toBe(false);
    expect(onWork).toHaveBeenCalledWith("/work/a.md");
  });
});

describe("文書の中を移ったとき", () => {
  it("Claude が開いた文書なら、文書を添える", () => {
    viewing.open(a, byClaude);
    viewing.work();
    expect(label()).toBe("a.md");
    expect(viewing.isPointed).toBe(false);
  });

  it("利用者の文書なら、添えるものを変えない", () => {
    viewing.open(a, byUser);
    viewing.select(a, passage);
    viewing.select(a, null);
    viewing.work();
    expect(label()).toBeNull();
  });
});

describe("文書を描き直したとき", () => {
  it("選んだ文章を外し、ほかの文書の文章は残す", () => {
    viewing.open(a, byUser);
    viewing.select(a, passage);
    viewing.select(b, null);
    expect(label()).toBe("a.md Line 3");
    viewing.select(a, null);
    expect(label()).toBeNull();
  });

  it("文書の全体は残す", () => {
    viewing.open(a, byUser);
    viewing.select(a, null);
    expect(label()).toBe("a.md");
  });

  it("離れている間に中身が変わっていたら、選んだ文章を外す", () => {
    viewing.open(a, byUser);
    viewing.select(a, passage);
    viewing.open(b, byClaude);
    viewing.open(fileOf("a.md", "v2"), byClaude);
    expect(label()).toBeNull();
  });
});

describe("会話を始めたことのあるフォルダー", () => {
  const cwd = () => report.mock.lastCall?.[0].cwd ?? null;

  it("知らせ、同じものは知らせ直さない", () => {
    viewing.open(a, byUser);
    viewing.setFolder(a.path, "/work");
    expect(cwd()).toBe("/work");
    expect(label()).toBe("a.md");
    const { length } = report.mock.calls;
    viewing.setFolder(a.path, "/work");
    expect(report).toHaveBeenCalledTimes(length);
  });

  it("文書を出し終える前に届いても、出たときに合わせる", () => {
    viewing.open(a, byUser);
    viewing.setFolder(a.path, "/work");
    viewing.setFolder(b.path, "/other");
    expect(cwd()).toBe("/work");
    viewing.open(b, byUser);
    expect(cwd()).toBe("/other");
  });

  it("Claude が別の文書を開いても、利用者の文書のものを残す", () => {
    viewing.open(a, byUser);
    viewing.setFolder(a.path, "/work");
    viewing.select(a, passage);
    viewing.setFolder(b.path, null);
    viewing.open(b, byClaude);
    viewing.setFolder(b.path, "/other");
    expect(cwd()).toBe("/work");
    expect(label()).toBe("a.md Line 3");
  });

  it("Claude が開いた文書を利用者が使ったら、その文書のものにする", () => {
    viewing.open(a, byUser);
    viewing.setFolder(a.path, "/work");
    viewing.open(b, byClaude);
    viewing.setFolder(b.path, "/other");
    viewing.work();
    expect(cwd()).toBe("/other");
    expect(label()).toBe("b.md");
  });
});
