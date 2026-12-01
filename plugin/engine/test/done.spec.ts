// 看起来做完了、会话结束了的提醒（shared/done.ts 判断，done.ts 交给主会话）。
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { doneEvents } from "../src/done";
import { doneHint, type DoneInput } from "../src/shared/done";

const now = Date.parse("2026-12-02T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const old = iso(now - 30 * 3600_000);

const input = (over: Partial<DoneInput> = {}): DoneInput => ({
  status: "doing", snoozed: false, touched: old, items: [], openAsks: 0, waitingReplies: 0, prs: [], archived: false, ...over,
});

describe("看起来做完了没有", () => {
  it("子项都办完了、或提到的 PR 都合了关了，没有开着的问题和待发出，一天没动静：可能做完了", () => {
    expect(doneHint(input({ items: [{ status: "done" }, { status: "dropped" }] }), now)).toEqual({ kind: "maybe_done", why: "items", prs: [] });
    expect(doneHint(input({ prs: [{ pr: "o/r#1", state: "merged" }, { pr: "o/r#2", state: "closed" }] }), now)).toEqual({ kind: "maybe_done", why: "prs", prs: ["o/r#1", "o/r#2"] });
  });

  it("还有没办完的子项、开着的 PR、问题、待发出，或者一天内有动静：不算", () => {
    expect(doneHint(input({ items: [{ status: "done" }, { status: "doing" }] }), now)).toBeNull();
    expect(doneHint(input({ items: [{ status: "dropped" }] }), now)).toBeNull();
    expect(doneHint(input({ prs: [{ pr: "o/r#1", state: "merged" }, { pr: "o/r#2", state: "open" }] }), now)).toBeNull();
    expect(doneHint(input({ items: [{ status: "done" }], openAsks: 1 }), now)).toBeNull();
    expect(doneHint(input({ items: [{ status: "done" }], waitingReplies: 1 }), now)).toBeNull();
    expect(doneHint(input({ items: [{ status: "done" }], touched: iso(now - 3600_000) }), now)).toBeNull();
    expect(doneHint(input({ items: [{ status: "done" }], status: "done" }), now)).toBeNull();
    expect(doneHint(input({ items: [{ status: "done" }], snoozed: true }), now)).toBeNull();
  });

  it("会话归档了、事情还挂着：会话结束了（可能做完了的优先）", () => {
    expect(doneHint(input({ session: "local_a", archived: true, touched: iso(now) }), now)).toEqual({ kind: "session_ended" });
    expect(doneHint(input({ session: "local_a", archived: true, items: [{ status: "done" }] }), now)).toMatchObject({ kind: "maybe_done" });
  });
});

describe("交给主会话", () => {
  let before: string | undefined;
  let h: string;
  beforeEach(() => {
    before = process.env.CHIEF_HOME;
    h = mkdtempSync(join(tmpdir(), "chief-done-"));
    process.env.CHIEF_HOME = h;
  });
  afterEach(() => {
    if (before === undefined) delete process.env.CHIEF_HOME;
    else process.env.CHIEF_HOME = before;
  });

  it("读事情、PR 状态、会话动静，每件一条，按事情的更新时间 / 会话去重", () => {
    const thing = (id: number, over: Record<string, unknown>) => ({ id, title: `事 ${id}`, status: "doing", progress: "", events: [], updatedAt: old, log: [], ...over });
    writeFileSync(join(h, "things.json"), JSON.stringify({ nextThing: 4, nextAsk: 1, asks: [], things: [
      thing(1, { session: "local_a", items: [{ id: 1, title: "x", status: "done", updatedAt: old }] }),
      thing(2, { keys: ["github:o/r/pull/9"] }),
      thing(3, { session: "local_c" }),
    ] }));
    writeFileSync(join(h, "refs.json"), JSON.stringify({ prs: { "o/r#9": { state: "merged" } }, links: { t2: ["o/r#9"] }, seen: {}, missing: {} }));
    writeFileSync(join(h, "activity.json"), JSON.stringify({ local_a: { at: old, archived: false }, local_c: { at: old, archived: true } }));
    const out = doneEvents(now);
    expect(out.map((x) => [x.event.kind, x.dedupe])).toEqual([
      ["thing.maybe_done", `maybe-done:1:${old}`],
      ["thing.maybe_done", `maybe-done:2:${old}`],
      ["thing.session_ended", "session-ended:3:local_c"],
    ]);
    expect(out[1]!.event.text).toContain("o/r#9");
    expect(out[0]!.event).toMatchObject({ source: "chief", keys: ["local_a"], affected: { things: [1] } });
  });
});
