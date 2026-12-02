// 跑在别的应用里：每个应用一把确认钥匙、chief session 写请求等结果、Antigravity 的会话记录。
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules", "tsx", "dist", "esm", "index.mjs");
const CLI = join(ROOT, "src", "cli.ts");
const A = "ab".repeat(32);
const B = "cd".repeat(32);

function run(h: string, input: string, ...args: string[]): string {
  return execFileSync(process.execPath, ["--import", TSX, CLI, ...args], { env: { ...process.env, CHIEF_HOME: h }, encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] });
}

function fails(h: string, input: string, ...args: string[]): string {
  try {
    run(h, input, ...args);
  } catch (error) {
    return String((error as { stderr?: string }).stderr);
  }
  throw new Error("应该失败");
}

describe("每个应用一把钥匙", () => {
  it("Claude 的和 Antigravity 的都能用；同一个应用不让悄悄换；加一把要记下来提醒你", () => {
    const h = mkdtempSync(join(tmpdir(), "chief-hosts-"));
    run(h, A, "key", "set");
    expect(fails(h, B, "key", "set")).toContain("已经配过另一把");
    run(h, B, "key", "set", "--host", "antigravity");
    expect(run(h, A, "key", "check")).toContain("对上了");
    expect(run(h, B, "key", "check")).toContain("对上了");
    expect(fails(h, "ef".repeat(32), "key", "set", "--host", "antigravity")).toContain("已经配过另一把");
    expect(fails(h, "ef".repeat(32), "key", "check")).toContain("对不上");
    const log = readFileSync(join(h, "key-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { what: string; host?: string });
    expect(log.map((x) => [x.what, x.host ?? null])).toEqual([["first", null], ["set", "antigravity"]]);
    expect(fails(h, B, "key", "set", "--host", "Bad Name")).toContain("--host");
  });
});

describe("chief session", () => {
  it("写请求，等应用的适配把结果写回来", async () => {
    const h = mkdtempSync(join(tmpdir(), "chief-hosts-"));
    const p = spawn(process.execPath, ["--import", TSX, CLI, "session", "start", "--title", "PROJ-1 压测"], { env: { ...process.env, CHIEF_HOME: h }, stdio: ["pipe", "pipe", "pipe"] });
    p.stdin.end("去 ~/code/shop 看 PROJ-1");
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    // 假装 sidecar：等请求出现，写结果。
    const req = await new Promise<{ id: string; op: string; title: string; text: string }>((ok) => {
      const t = setInterval(() => {
        try {
          const line = readFileSync(join(h, "session-requests.jsonl"), "utf8").trim();
          if (line) { clearInterval(t); ok(JSON.parse(line)); }
        } catch { /* 还没有 */ }
      }, 100);
    });
    expect(req).toMatchObject({ op: "start", title: "PROJ-1 压测", text: "去 ~/code/shop 看 PROJ-1" });
    mkdirSync(join(h, "session-results"), { recursive: true });
    writeFileSync(join(h, "session-results", `${req.id}.json`), JSON.stringify({ ok: true, session: "7e9054f9-3a1a-4e5e-b059-d9abaadc3425" }));
    await new Promise((ok) => p.on("close", ok));
    expect(JSON.parse(out)).toEqual({ session: "7e9054f9-3a1a-4e5e-b059-d9abaadc3425" });
  });

  it("send 只认 Antigravity 的会话编号或 hub", () => {
    const h = mkdtempSync(join(tmpdir(), "chief-hosts-"));
    expect(fails(h, "你好", "session", "send", "local_abc")).toContain("会话编号");
    expect(fails(h, "", "session", "send", "hub")).toContain("标准输入");
  });

  it("list 读 Antigravity 的会话记录", () => {
    const h = mkdtempSync(join(tmpdir(), "chief-hosts-"));
    const ag = mkdtempSync(join(tmpdir(), "chief-ag-"));
    const id = "6c1aa357-4553-400f-b71d-9fb4222d197a";
    const dir = join(ag, "brain", id, ".system_generated", "logs");
    mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString();
    writeFileSync(join(dir, "transcript.jsonl"), [
      { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: now, content: "看看 PROJ-1" },
      { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: now, content: "压测跑完了，P99 120ms" },
    ].map((x) => JSON.stringify(x)).join("\n") + "\n");
    const out = execFileSync(process.execPath, ["--import", TSX, CLI, "session", "list"], { env: { ...process.env, CHIEF_HOME: h, CHIEF_ANTIGRAVITY_DIR: ag }, encoding: "utf8" });
    expect(JSON.parse(out)).toEqual([{ session: id, at: now, last: "压测跑完了，P99 120ms" }]);
  });
});
