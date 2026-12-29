// 改、删已经发出去的那条：命令行只记下来（带钥匙），引擎每秒去办；Slack、GitHub 那一层调对接口。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { recoverSending } from "../src/engine";
import { replyHash } from "../src/gate";
import { GitHubSource, commentPath } from "../src/sources/github";
import type { Amend, Posted, Reply } from "../src/shared/types";

const ROOT = resolve(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules", "tsx", "dist", "esm", "index.mjs");
const CLI = join(ROOT, "src", "cli.ts");
const KEY = "ab".repeat(32);

function home(): string {
  return mkdtempSync(join(tmpdir(), "chief-amend-"));
}

function run(h: string, input: string, ...args: string[]): string {
  return execFileSync(process.execPath, ["--import", TSX, CLI, ...args], { env: { ...process.env, CHIEF_HOME: h }, encoding: "utf8", input });
}

function fails(h: string, input: string, ...args: string[]): string {
  try {
    run(h, input, ...args);
  } catch (error) {
    return String((error as { stderr?: string }).stderr);
  }
  throw new Error("没失败");
}

const now = new Date().toISOString();
const base = (id: number, patch: Partial<Reply>): Reply => ({
  id, event: id, source: "slack", target: { channel: "D1", ts: `${id}.0` }, context: { who: "Bob", where: "Bob 的私信", said: "看了吗", url: null },
  body: "看过了，没问题", status: "sent", by: "you", at: now, sentAt: now, ...patch,
});
const slack = (ts: string[] = ["9.0"], files?: string[]): Posted => ({ source: "slack", channel: "D1", ts, ...(files ? { files } : {}) });

function setup(items: Reply[]): string {
  const h = home();
  run(h, "", "cursor");
  run(h, KEY, "key", "set");
  writeFileSync(join(h, "replies.json"), JSON.stringify({ nextId: items.length + 1, items }));
  return h;
}
const rows = (h: string) => (JSON.parse(readFileSync(join(h, "replies.json"), "utf8")) as { items: Reply[] }).items;
const row = (h: string, id: number) => rows(h).find((r) => r.id === id)!;
const yours = (text?: string) => JSON.stringify({ key: KEY, ...(text !== undefined ? { text } : {}) });

describe("chief reply edit-sent / delete-sent", () => {
  it("只认你的钥匙；只改得了发出去的、记下了落点的；拦下时说清怎么办", () => {
    const h = setup([
      base(1, { posted: slack() }),
      base(2, { status: "queued", sendAt: now }),
      base(3, { kind: "approve", source: "github", target: { ref: "o/r#3" }, body: "" }),
      base(4, { source: "jira", target: { key: "PROJ-4" } }),
      base(5, {}),
      base(6, { posted: slack(["9.0", "9.1"]) }),
      base(7, { source: "github", target: { ref: "o/r#7" }, posted: { source: "github", repo: "o/r", comment: 77 } }),
    ]);
    // 主会话没有钥匙：改不了、删不了。
    expect(fails(h, JSON.stringify({ key: "cd".repeat(32), text: "x" }), "reply", "edit-sent", "1")).toContain("只能你在面板上点");
    expect(fails(h, "不是 JSON", "reply", "delete-sent", "1")).toContain("标准输入给 JSON");
    expect(fails(h, yours(""), "reply", "edit-sent", "1")).toContain("正文是空的");
    expect(fails(h, yours("看过了，没问题"), "reply", "edit-sent", "1")).toContain("不用改");
    expect(fails(h, yours(), "reply", "delete-sent", "2")).toContain("还能撤回");
    expect(fails(h, yours(), "reply", "delete-sent", "3")).toContain("approve 发出去以后撤不回");
    expect(fails(h, yours(), "reply", "delete-sent", "4")).toContain("Jira 上发出去的评论还不能在这里改、删");
    expect(fails(h, yours(), "reply", "delete-sent", "5")).toContain("不知道这条发到哪了");
    // 长消息被切成了几段：能删，改不了。
    expect(fails(h, yours("改一下"), "reply", "edit-sent", "6")).toContain("只能删");
    expect(run(h, yours(), "reply", "delete-sent", "6")).toContain("马上去删");
    // 记下来，等引擎去办；还在办的时候不能再点。
    expect(run(h, yours("看过了，下午合"), "reply", "edit-sent", "1")).toContain("马上去改");
    expect(row(h, 1).amend).toMatchObject({ kind: "edit", status: "pending", text: "看过了，下午合" });
    expect(row(h, 1).body).toBe("看过了，没问题");
    expect(fails(h, yours(), "reply", "delete-sent", "1")).toContain("还在办");
    run(h, yours(), "reply", "delete-sent", "7");
    expect(row(h, 7).amend).toMatchObject({ kind: "delete", status: "pending" });
  });

  it("删掉了的不能再删、再改", () => {
    const h = setup([base(1, { posted: slack(), amend: { kind: "delete", status: "done", at: now, doneAt: now } })]);
    expect(fails(h, yours(), "reply", "delete-sent", "1")).toContain("已经删掉了");
    expect(fails(h, yours("x"), "reply", "edit-sent", "1")).toContain("已经删掉了");
  });
});

describe("引擎去办改、删", () => {
  type Found = { url: string | null; posted?: Posted };
  async function engineIn(h: string, fn: (e: { amendDue: () => Promise<void>; sendDue: () => Promise<void> }, seen: { r: Reply; a: Amend }[], notes: string[]) => Promise<void>, amend?: (r: Reply, a: Amend) => Promise<void>, send?: (r: Reply) => Promise<Found>, findSent?: (r: Reply, since: string) => Promise<Found | null>): Promise<void> {
    const before = process.env.CHIEF_HOME;
    process.env.CHIEF_HOME = h;
    try {
      const { Engine } = await import("../src/engine");
      const seen: { r: Reply; a: Amend }[] = [];
      const notes: string[] = [];
      const e = new Engine({
        amend: async (r, a) => {
          seen.push({ r, a });
          if (amend) await amend(r, a);
        },
        send: send ?? (async () => ({ url: null })),
        notify: (title, body) => void notes.push(`${title}｜${body}`),
        ...(findSent ? { findSent } : {}),
      });
      await fn(e, seen, notes);
    } finally {
      if (before === undefined) delete process.env.CHIEF_HOME;
      else process.env.CHIEF_HOME = before;
    }
  }

  it("改成了：正文换成新的，原来的留着；删成了：标成删掉；没成：写明原因、弹通知；只办一次", async () => {
    const h = setup([
      base(1, { posted: slack(), amend: { kind: "edit", status: "pending", at: now, text: "看过了，下午合" } }),
      base(2, { posted: slack(), amend: { kind: "delete", status: "pending", at: now } }),
      base(3, { posted: slack(), amend: { kind: "delete", status: "pending", at: now } }),
      base(4, { posted: slack() }),
    ]);
    const during: (string | undefined)[] = [];
    await engineIn(h, async (e, seen, notes) => {
      await e.amendDue();
      expect(seen.map((x) => `${x.r.id}:${x.a.kind}`)).toEqual(["1:edit", "2:delete", "3:delete"]);
      expect(notes.join()).toContain("cant_delete_message");
      await e.amendDue();
      expect(seen).toHaveLength(3);
    }, async (r) => {
      during.push(row(h, r.id).amend?.status);
      if (r.id === 3) throw new Error("cant_delete_message");
    });
    // 办的时候文件里是 working（别的进程看得到，不会再办一次）。
    expect(during).toEqual(["working", "working", "working"]);
    expect(row(h, 1)).toMatchObject({ body: "看过了，下午合", amend: { kind: "edit", status: "done", previous: "看过了，没问题" } });
    expect(row(h, 1).amend?.doneAt).toBeTruthy();
    expect(row(h, 2).amend).toMatchObject({ kind: "delete", status: "done" });
    expect(row(h, 3).amend).toMatchObject({ kind: "delete", status: "failed", error: "cant_delete_message" });
    expect(row(h, 4).amend).toBeUndefined();
  });

  it("发出去时记下落点（之后才改得了、删得了）", async () => {
    const h = home();
    const ev = { id: 1, at: now, source: "slack", kind: "message.received", title: "Bob 的私信", url: null, from: "Bob", fromId: "U0BOB", text: "看了吗", why: ["dm"], keys: [], reply: { channel: "D1", ts: "1.0" } };
    writeFileSync(join(h, "events.jsonl"), `${JSON.stringify(ev)}\n`);
    run(h, "", "cursor");
    run(h, KEY, "key", "set");
    writeFileSync(join(h, "drafts", "a.md"), "看过了");
    run(h, "", "reply", "add", "--event", "1", "--file", join(h, "drafts", "a.md"));
    run(h, JSON.stringify({ key: KEY, how: "panel" }), "reply", "confirm", "1");
    const file = JSON.parse(readFileSync(join(h, "replies.json"), "utf8")) as { items: Reply[] };
    file.items[0]!.sendAt = new Date(Date.now() - 1000).toISOString();
    writeFileSync(join(h, "replies.json"), JSON.stringify(file));
    await engineIn(h, async (e) => {
      await e.sendDue();
    }, undefined, async () => ({ url: null, posted: slack(["9.0", "9.1"], ["F1"]) }));
    expect(row(h, 1)).toMatchObject({ status: "sent", posted: slack(["9.0", "9.1"], ["F1"]) });
  });

  // 你点了发送、在排队的 GitHub 评论（确认时的指纹对得上）。
  const queued = (id: number, patch: Partial<Reply> = {}): Reply => {
    const r = base(id, { source: "github", target: { ref: `o/r#${id}` }, status: "queued", sendAt: new Date(Date.now() - 1000).toISOString(), ...patch });
    delete r.sentAt;
    r.confirm = { how: "panel", at: now, hash: replyHash(r) };
    return r;
  };
  // 没发出去以后你又点了发送。
  const requeue = (h: string, id: number) => {
    const file = JSON.parse(readFileSync(join(h, "replies.json"), "utf8")) as { items: Reply[] };
    const r = file.items.find((x) => x.id === id)!;
    Object.assign(r, { status: "queued", sendAt: new Date(Date.now() - 1000).toISOString() });
    delete r.error;
    writeFileSync(join(h, "replies.json"), JSON.stringify(file));
  };
  const landed: Found = { url: "https://github.com/o/r/pull/1#issuecomment-5", posted: { source: "github", repo: "o/r", comment: 5 } };

  it("上次 gh 卡住被掐掉、评论其实发出去了：再点发送先查，查到了记成发出去了，不再发一遍", async () => {
    const h = setup([queued(1)]);
    const sent: number[] = [];
    const asked: string[] = [];
    await engineIn(h, async (e) => {
      await e.sendDue();
      expect(row(h, 1)).toMatchObject({ status: "failed", error: "取消了" });
      const tried = row(h, 1).tried!;
      expect(Date.parse(tried)).toBeGreaterThan(0);
      requeue(h, 1);
      await e.sendDue();
      expect(asked).toEqual([tried]);
    }, undefined, async (r) => {
      sent.push(r.id);
      throw new Error("取消了");
    }, async (_r, since) => {
      asked.push(since);
      return landed;
    });
    expect(sent).toEqual([1]);
    expect(row(h, 1)).toMatchObject({ status: "sent", url: landed.url, posted: landed.posted });
  });

  it("第一次发不查；再发时没查到就照发；查不了就先不发，写明原因", async () => {
    const tried = new Date(Date.now() - 60_000).toISOString();
    const h = setup([queued(1), queued(2, { tried }), queued(3, { tried })]);
    const sent: number[] = [];
    const asked: number[] = [];
    await engineIn(h, async (e, _seen, notes) => {
      await e.sendDue();
      expect(notes.join()).toContain("查不了发出去没有");
    }, undefined, async (r) => {
      sent.push(r.id);
      return { url: null };
    }, async (r) => {
      asked.push(r.id);
      if (r.id === 3) throw new Error("gh 30 秒没回应");
      return null;
    });
    expect(asked).toEqual([2, 3]);
    expect(sent).toEqual([1, 2]);
    expect(row(h, 1)).toMatchObject({ status: "sent" });
    expect(row(h, 1).tried).toBeTruthy();
    expect(row(h, 2)).toMatchObject({ status: "sent", tried });
    expect(row(h, 3)).toMatchObject({ status: "failed", tried });
    expect(row(h, 3).error).toContain("gh 30 秒没回应");
  });

  it("引擎办到一半停了：重启时标成没成，让你去看一眼", () => {
    const h = setup([base(1, { posted: slack(), amend: { kind: "delete", status: "working", at: now } })]);
    const before = process.env.CHIEF_HOME;
    process.env.CHIEF_HOME = h;
    try {
      recoverSending();
    } finally {
      if (before === undefined) delete process.env.CHIEF_HOME;
      else process.env.CHIEF_HOME = before;
    }
    expect(row(h, 1).amend).toMatchObject({ status: "failed" });
    expect(row(h, 1).amend?.error).toContain("引擎重启时正在办");
  });
});

describe("Slack、GitHub 那一层", () => {
  it("Slack：长消息记下每一段；删的时候每段都删、附的图也删；改的时候带上署名行", async () => {
    const { SlackPlugin } = await import("../src/slack/plugin");
    const calls: string[] = [];
    const fake = {
      selfUserId: "U0ME",
      core: { callWebApi: async () => ({}) },
      on: () => {}, onError: () => {}, start: async () => {}, stop: async () => {},
      chat: {
        send: async (opts: { channel: string; markdown: string }) => ({ channel: opts.channel, ts: "9.0", chunkTs: opts.markdown.length > 5 ? ["9.0", "9.1"] : ["9.0"] }),
        update: async (opts: { channel: string; ts: string; markdown: string; attribution?: unknown }) => void calls.push(`update ${opts.channel} ${opts.ts} ${opts.markdown} ${JSON.stringify(opts.attribution)}`),
        delete: async (opts: { channel: string; ts: string }) => void calls.push(`delete ${opts.channel} ${opts.ts}`),
      },
      reactions: { add: async () => {} },
      files: {
        upload: async () => ({ id: "F1" }),
        delete: async (id: string) => {
          calls.push(`file ${id}`);
          if (id === "F2") throw new Error("cant_delete_file");
        },
      },
    };
    const plugin = new SlackPlugin({ createClient: async () => fake });
    await plugin.start({ secrets: { cookie_d: "xoxd-x" }, deliver: async () => {}, threadSeen: () => false, status: () => {}, log: () => {} });
    expect((await plugin.send({ channel: "D1", ts: "1.0" }, "短", true)).chunks).toBeUndefined();
    expect((await plugin.send({ channel: "D1", ts: "1.0" }, "这一条很长很长", true)).chunks).toEqual(["9.0", "9.1"]);
    expect(await plugin.deleteSent("D1", ["9.0", "9.1"], ["F1", "F2"])).toEqual(["F2：cant_delete_file"]);
    await plugin.editSent("D1", "9.0", "改好了", { text: "🤖 agent reply · confirmed by {self}", review: "confirmed" });
    expect(calls).toEqual([
      "delete D1 9.0", "delete D1 9.1", "file F1", "file F2",
      'update D1 9.0 改好了 {"text":"🤖 agent reply · confirmed by {self}","review":"confirmed"}',
    ]);
    await plugin.stop();
  });

  it("GitHub：评论记下编号；改、删走 issues/comments/<编号>；不是记下来的不拼进路径", async () => {
    const calls: string[][] = [];
    const src = new GitHubSource(async (args) => {
      calls.push([...args]);
      return args.includes("POST") ? JSON.stringify({ html_url: "https://github.com/o/r/pull/3#issuecomment-77", id: 77 }) : "";
    });
    const out = await src.comment("o/r#3", "LGTM", AbortSignal.timeout(5000));
    expect(out.posted).toEqual({ source: "github", repo: "o/r", comment: 77 });
    await src.editComment(out.posted!, "LGTM，合吧", AbortSignal.timeout(5000));
    await src.deleteComment(out.posted!, AbortSignal.timeout(5000));
    expect(calls.slice(1)).toEqual([
      ["api", "-X", "PATCH", "repos/o/r/issues/comments/77", "-f", "body=LGTM，合吧"],
      ["api", "-X", "DELETE", "repos/o/r/issues/comments/77"],
    ]);
    expect(() => commentPath({ source: "github", repo: "o/r/../x", comment: 1 })).toThrow("改不了");
    expect(() => commentPath({ source: "github", repo: "o/r", comment: -1 })).toThrow("改不了");
    expect(() => commentPath(slack())).toThrow("改不了");
  });
});
