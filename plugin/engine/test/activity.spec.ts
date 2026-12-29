import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hubPermissionMode, waitingQuestion } from "../src/activity";

describe("会话在等你回答", () => {
  const ask = { type: "assistant", message: { content: [{ type: "tool_use", name: "AskUserQuestion", id: "t1", input: { questions: [{ question: "确认发布吗？" }] } }] } };
  it("最后一个问你的对话框没回答：在等你", () => {
    expect(waitingQuestion([{ type: "user" }, ask])).toBe("确认发布吗？");
  });
  it("回答过了：不算", () => {
    expect(waitingQuestion([ask, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1" }] } }])).toBeNull();
  });
  it("没问过：不算", () => {
    expect(waitingQuestion([{ type: "assistant", message: { content: [{ type: "text", text: "好了" }] } }])).toBeNull();
  });
  const start = (id: string, title: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__ccd_session__start_session", id, input: { title } }] } });
  it("要开新会话、在等你点 Allow：也算在等你", () => {
    expect(waitingQuestion([{ type: "user" }, start("s1", "FE-02"), start("s2", "FE-05")])).toBe("它要开新会话 「FE-02」、「FE-05」，在等你点 Allow（App 每个都要你点）");
  });
  it("点过了：不算", () => {
    expect(waitingQuestion([start("s1", "FE-02"), { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "s1" }] } }])).toBeNull();
  });
});

describe("命令跑得久不算等你", () => {
  it("一个 Bash 一直没结果（截图、起服务）：不算在等你，要你拍板的由会话自己说", () => {
    const use = { type: "assistant", message: { content: [{ type: "tool_use", id: "b1", name: "Bash", input: { description: "截图" } }] } };
    expect(waitingQuestion([{ type: "user" }, use])).toBeNull();
  });
});

describe("主会话的权限模式", () => {
  let home: string;
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.HOME;
    home = mkdtempSync(join(tmpdir(), "chief-home-"));
    process.env.HOME = home;
  });
  afterEach(() => {
    process.env.HOME = saved;
  });
  const dir = () => {
    const d = join(home, "Library", "Application Support", "Claude", "claude-code-sessions", "acct", "org");
    mkdirSync(d, { recursive: true });
    return d;
  };
  const put = (file: string, rec: object, mtime: number) => {
    writeFileSync(file, JSON.stringify(rec));
    utimesSync(file, mtime, mtime);
  };

  it("没变的记录不再读：内容换了、改的时间和大小没变，还是记着的那份；时间一变就重读", () => {
    const f = join(dir(), "local_a.json");
    put(f, { title: "chief 消息中心", lastActivityAt: 1, permissionMode: "modeAAA" }, 1000);
    expect(hubPermissionMode()).toBe("modeAAA");
    put(f, { title: "chief 消息中心", lastActivityAt: 1, permissionMode: "modeBBB" }, 1000);
    expect(hubPermissionMode()).toBe("modeAAA");
    utimesSync(f, 2000, 2000);
    expect(hubPermissionMode()).toBe("modeBBB");
  });

  it("新开的主会话、归档了的、删掉了的都认得", () => {
    const d = dir();
    put(join(d, "local_a.json"), { title: "chief 消息中心", lastActivityAt: 1, permissionMode: "default" }, 1000);
    put(join(d, "local_w.json"), { title: "别的会话", lastActivityAt: 9, permissionMode: "plan" }, 1000);
    expect(hubPermissionMode()).toBe("default");
    put(join(d, "local_b.json"), { title: "chief 消息中心", lastActivityAt: 2, permissionMode: "bypassPermissions" }, 1000);
    expect(hubPermissionMode()).toBe("bypassPermissions");
    put(join(d, "local_b.json"), { title: "chief 消息中心", lastActivityAt: 2, permissionMode: "bypassPermissions", isArchived: true }, 2000);
    expect(hubPermissionMode()).toBe("default");
    rmSync(join(d, "local_a.json"));
    expect(hubPermissionMode()).toBeNull();
  });
});
