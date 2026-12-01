// 事情的子项、按会话找事情、进展的历史。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules", "tsx", "dist", "esm", "index.mjs");
const CLI = join(ROOT, "src", "cli.ts");

function home(): string {
  return mkdtempSync(join(tmpdir(), "chief-items-"));
}

function chief(h: string, input: string | null, ...args: string[]): string {
  return execFileSync(process.execPath, ["--import", TSX, CLI, ...args], { env: { ...process.env, CHIEF_HOME: h }, encoding: "utf8", ...(input === null ? {} : { input }), stdio: ["pipe", "pipe", "pipe"] });
}

function chiefFails(h: string, input: string | null, ...args: string[]): string {
  try {
    chief(h, input, ...args);
  } catch (error) {
    return String((error as { stderr?: string }).stderr);
  }
  throw new Error("没失败");
}

const things = (h: string) => JSON.parse(readFileSync(join(h, "things.json"), "utf8")).things;

describe("子项", () => {
  it("加、按 id 或标题改；子项的进展换掉卡片那一行，进展和结果都进历史", () => {
    const h = home();
    chief(h, JSON.stringify({ progress: "开工", items: [{ title: "升级向导本体" }, { title: "可保留商品判断", status: "waiting_others" }] }), "thing", "add", "--title", "迁移工具");
    let x = things(h)[0];
    expect(x.items.map((i: { id: number; title: string; status: string }) => [i.id, i.title, i.status])).toEqual([[1, "升级向导本体", "doing"], [2, "可保留商品判断", "waiting_others"]]);

    const out = JSON.parse(chief(h, JSON.stringify({ item: { id: 1, status: "done", result: "admin#10815（升级向导的 PR）合进 release/incy" } }), "thing", "update", "1"));
    expect(out.items).toEqual([{ id: 1, title: "升级向导本体", status: "done" }]);
    chief(h, JSON.stringify({ item: { title: "可保留商品判断", progress: "判断改好了，等 review" } }), "thing", "update", "1");
    chief(h, JSON.stringify({ item: { title: "切回 1.0 弹框", progress: "按 Zing 的新规则改" } }), "thing", "update", "1");
    x = things(h)[0];
    expect(x.items).toHaveLength(3);
    expect(x.items[0]).toMatchObject({ status: "done", results: ["admin#10815（升级向导的 PR）合进 release/incy"] });
    expect(x.items[1]).toMatchObject({ status: "waiting_others", progress: "判断改好了，等 review" });
    expect(x.progress).toBe("「切回 1.0 弹框」按 Zing 的新规则改");
    expect(x.log.map((l: { text: string }) => l.text)).toEqual([
      "开工", "加了子项「升级向导本体」", "加了子项「可保留商品判断」",
      "「升级向导本体」办完了", "「升级向导本体」结果：admin#10815（升级向导的 PR）合进 release/incy",
      "「可保留商品判断」判断改好了，等 review",
      "加了子项「切回 1.0 弹框」", "「切回 1.0 弹框」按 Zing 的新规则改",
    ]);
    // 整件事自己的进展照旧写在卡片那一行。
    chief(h, JSON.stringify({ progress: "三个 PR 开着", item: { id: 3, progress: "改完了" } }), "thing", "update", "1");
    expect(things(h)[0].progress).toBe("三个 PR 开着");
  });

  it("不对的子项：报错、什么都不写", () => {
    const h = home();
    chief(h, "", "thing", "add", "--title", "迁移工具");
    expect(chiefFails(h, JSON.stringify({ item: { id: 9, progress: "x" } }), "thing", "update", "1")).toMatch(/没有子项 9/);
    expect(chiefFails(h, JSON.stringify({ item: { progress: "x" } }), "thing", "update", "1")).toMatch(/要有 id/);
    expect(chiefFails(h, JSON.stringify({ item: { title: "a", status: "waiting_you" } }), "thing", "update", "1")).toMatch(/要你定的问题挂在整件事上/);
    expect(chiefFails(h, JSON.stringify({ items: "a" }), "thing", "update", "1")).toMatch(/items 要是数组/);
    expect(things(h)[0].items).toBeUndefined();
  });
});

describe("按会话找事情", () => {
  it("thing find 认会话编号，也认键；办完的不算", () => {
    const h = home();
    chief(h, "", "thing", "add", "--title", "迁移工具", "--session", "local_abc", "--key", "jira:RTC-1");
    chief(h, "", "thing", "add", "--title", "OS 加一行", "--session", "local_abc");
    chief(h, "", "thing", "add", "--title", "别的", "--session", "local_xyz");
    const ids = (out: string) => JSON.parse(out).map((x: { id: number }) => x.id);
    expect(ids(chief(h, null, "thing", "find", "local_abc"))).toEqual([1, 2]);
    expect(ids(chief(h, null, "thing", "find", "jira:RTC-1"))).toEqual([1]);
    chief(h, "", "thing", "update", "2", "--status", "done");
    expect(ids(chief(h, null, "thing", "find", "local_abc"))).toEqual([1]);
  });
});

describe("进展的历史", () => {
  it("留最近 100 条", () => {
    const h = home();
    chief(h, "", "thing", "add", "--title", "迁移工具");
    for (let i = 0; i < 4; i++) chief(h, JSON.stringify({ items: Array.from({ length: 30 }, (_, j) => ({ title: `子项${j}`, progress: `第 ${i} 轮` })) }), "thing", "update", "1");
    const x = things(h)[0];
    expect(x.log).toHaveLength(100);
    expect(x.log.at(-1).text).toBe("「子项29」第 3 轮");
  });
});
