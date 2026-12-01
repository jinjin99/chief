// 回复附的图和正文合成一条发（gabriel-slack 的 files.uploadMany）；库不支持、或者合不成，退回先发正文、再一张图一条。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { GabrielClient } from "gabriel-slack";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { GabrielClientLike } from "../src/slack/plugin";
import type { Reply } from "../src/shared/types";

const ROOT = resolve(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules", "tsx", "dist", "esm", "index.mjs");
const CLI = join(ROOT, "src", "cli.ts");
const KEY = "cd".repeat(32);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const ATTR = { text: "🤖 agent reply · sent for {self}", review: "unconfirmed" as const };

function home(): string {
  return mkdtempSync(join(tmpdir(), "chief-together-"));
}

function run(h: string, input: string, ...args: string[]): string {
  return execFileSync(process.execPath, ["--import", TSX, CLI, ...args], { env: { ...process.env, CHIEF_HOME: h }, encoding: "utf8", input });
}

// 带上传错误码的错（像 gabriel-slack 的 GabrielError）。
function slackError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

type Many = { channel: string; threadTs?: string; markdown: string; attribution?: unknown; files: { filename: string; content: Uint8Array; mimeType?: string }[] };

// 假的 gabriel-slack 客户端：记下每次调用；many 决定 uploadMany 怎么回（不给就是旧版，没有 uploadMany）。
function fakeClient(opts: { many?: (o: Many) => Promise<{ files: { id?: string }[]; ts?: string }>; shares?: Record<string, string> } = {}) {
  const calls: string[] = [];
  let n = 0;
  const client = {
    selfUserId: "U0ME",
    core: {
      callWebApi: async (method: string, fields?: Record<string, unknown>) => {
        calls.push(`${method} ${JSON.stringify(fields ?? {})}`);
        if (method === "conversations.open") return { channel: { id: "D7" } };
        if (method === "files.info") {
          const ts = opts.shares?.[String(fields?.file)];
          return ts ? { file: { shares: { private: { D1: [{ ts }] } } } } : { file: {} };
        }
        return {};
      },
    },
    on: () => {}, onError: () => {}, start: async () => {}, stop: async () => {},
    chat: {
      send: async (o: { channel: string; threadTs?: string; markdown: string }) => {
        calls.push(`send ${o.channel} ${o.threadTs ?? "顶层"} ${o.markdown}`);
        return { channel: o.channel, ts: `${++n}0.0` };
      },
    },
    reactions: { add: async () => {} },
    files: {
      upload: async (o: { filename: string; channel?: string; threadTs?: string }) => {
        calls.push(`upload ${o.filename} ${o.channel} ${o.threadTs ?? "顶层"}`);
        if (o.filename === "bad.png") throw new Error("blocked_file_type");
        return { id: `F-${o.filename}` };
      },
      ...(opts.many
        ? {
            uploadMany: async (o: Many) => {
              calls.push(`many ${o.channel} ${o.threadTs ?? "顶层"} ${o.markdown} [${o.files.map((f) => `${f.filename}:${f.mimeType}:${f.content.length}`).join(",")}] ${JSON.stringify(o.attribution)}`);
              return opts.many!(o);
            },
          }
        : {}),
    },
  };
  return { client, calls };
}

async function started(client: unknown) {
  const { SlackPlugin } = await import("../src/slack/plugin");
  const logs: string[] = [];
  const plugin = new SlackPlugin({ createClient: async () => client as never });
  await plugin.start({ secrets: { cookie_d: "xoxd-x" }, deliver: async () => {}, threadSeen: () => false, status: () => {}, log: (m: string) => void logs.push(m) });
  return { plugin, logs };
}

function images(...names: string[]) {
  const d = home();
  return names.map((name) => {
    writeFileSync(join(d, name), PNG);
    return { file: join(d, name), name, mime: "image/png" };
  });
}

describe("Slack 插件：图和正文合成一条", () => {
  it("装的 gabriel-slack 带 files.uploadMany，合得上插件要的样子（建客户端那处 as unknown 不核对，这里编译时核对）", () => {
    expectTypeOf<GabrielClient["files"]["uploadMany"]>().toExtend<NonNullable<NonNullable<GabrielClientLike["files"]>["uploadMany"]>>();
  });

  it("有 uploadMany：一次发出去，图跟着正文落在同一个地方；不再单独发正文、单独发图", async () => {
    const { client, calls } = fakeClient({ many: async (o) => ({ files: o.files.map((f) => ({ id: `F-${f.filename}` })), ts: "77.0" }) });
    const { plugin } = await started(client);
    const two = images("a.png", "b.png");

    // 回到对方那条的 thread。
    const inThread = await plugin.send({ channel: "C1", ts: "1.0", audience: "channel" }, "架构图在下面", true, ATTR, two);
    expect(inThread).toEqual({ ref: "C1:77.0", channel: "C1", ts: "77.0", threadTs: "1.0", files: ["F-a.png", "F-b.png"], together: true });
    // 直接回在频道里：图就在这条回复里，不再进它自己的 thread。
    const inline = await plugin.send({ channel: "C1", ts: "1.0", audience: "channel" }, "看图", false, false, two);
    expect(inline).toMatchObject({ channel: "C1", ts: "77.0", together: true });
    expect(inline.threadTs).toBeUndefined();
    // 主动发给人：先打开私信，图和正文一条。
    const dm = await plugin.sendNew("U0ABC123", "jk 你好", undefined, false, images("c.png"));
    expect(dm).toMatchObject({ channel: "D7", ts: "77.0", direct: true, files: ["F-c.png"], together: true });

    expect(calls.filter((c) => !c.startsWith("conversations.open"))).toEqual([
      `many C1 1.0 架构图在下面 [a.png:image/png:${PNG.length},b.png:image/png:${PNG.length}] ${JSON.stringify(ATTR)}`,
      `many C1 顶层 看图 [a.png:image/png:${PNG.length},b.png:image/png:${PNG.length}] false`,
      `many D7 顶层 jk 你好 [c.png:image/png:${PNG.length}] false`,
    ]);
    await plugin.stop();
  });

  it("没图的照旧只发正文；旧版 gabriel-slack（没有 uploadMany）照旧先发正文、再一张图一条", async () => {
    const withMany = fakeClient({ many: async () => ({ files: [], ts: "77.0" }) });
    const a = await started(withMany.client);
    expect(await a.plugin.send({ channel: "D1", ts: "1.0" }, "好的", true)).toEqual({ ref: "D1:10.0", channel: "D1", ts: "10.0", threadTs: "1.0", direct: true });
    expect(withMany.calls).toEqual(["send D1 1.0 好的"]);
    await a.plugin.stop();

    const old = fakeClient();
    const b = await started(old.client);
    const sent = await b.plugin.send({ channel: "C1", ts: "1.0", audience: "channel" }, "看图", false, false, images("a.png", "bad.png"));
    expect(sent).toEqual({ ref: "C1:10.0", channel: "C1", ts: "10.0", files: ["F-a.png"], imagesFailed: ["bad.png：blocked_file_type"] });
    expect(old.calls).toEqual(["send C1 顶层 看图", "upload a.png C1 10.0", "upload bad.png C1 10.0"]);
    await b.plugin.stop();
  });

  it("没拿到这条的 ts：去问 Slack 第一张图分享在哪；还是没有就照样算发出去了，只是记不下落点", async () => {
    const found = fakeClient({ many: async () => ({ files: [{ id: "F1" }, { id: "F2" }] }), shares: { F1: "88.0" } });
    const a = await started(found.client);
    expect(await a.plugin.send({ channel: "D1", ts: "1.0" }, "图", false, false, images("a.png", "b.png"))).toMatchObject({ ref: "D1:88.0", ts: "88.0", files: ["F1", "F2"], together: true });
    expect(found.calls.at(-1)).toBe('files.info {"file":"F1"}');
    await a.plugin.stop();

    const lost = fakeClient({ many: async () => ({ files: [{ id: "F1" }] }) });
    const b = await started(lost.client);
    expect(await b.plugin.send({ channel: "D1", ts: "1.0" }, "图", false, false, images("a.png"))).toEqual({ ref: "", channel: "D1", ts: "", direct: true, files: ["F1"], together: true });
    expect(b.logs.join("\n")).toContain("没拿到这条消息的编号");
    await b.plugin.stop();
  });

  it("合不成、什么都没发出去（哪张图没传上、正文太长、Slack 不收这种写法）：改成分开发，正文照发", async () => {
    for (const err of [
      slackError("SLACK_API_ERROR", "file 2 of 2 (b.png): file upload failed (HTTP 413)"),
      slackError("MSG_TOO_LONG", "files.uploadMany: `markdown` is 12000 characters as Slack counts them; one message fits 11500."),
      slackError("SLACK_API_ERROR", "files.completeUpload: invalid_blocks"),
      slackError("PERMISSION_DENIED", "upload rejected: file_uploads_disabled"),
      slackError("NETWORK_TIMEOUT", "file 1 of 2 (a.png): request to files.slack.com failed"),
    ]) {
      const { client, calls } = fakeClient({ many: async () => Promise.reject(err) });
      const { plugin, logs } = await started(client);
      const sent = await plugin.send({ channel: "D1", ts: "1.0" }, "看图", false, false, images("a.png", "b.png"));
      expect(sent).toMatchObject({ channel: "D1", ts: "10.0", files: ["F-a.png", "F-b.png"] });
      expect(sent.together).toBeUndefined();
      expect(calls.slice(1)).toEqual(["send D1 顶层 看图", "upload a.png D1 顶层", "upload b.png D1 顶层"]);
      expect(logs.join("\n")).toContain("没合成一条，分开发");
      await plugin.stop();
    }
  });

  it("分享那一步超时、服务器出错：可能已经发出去了，不再发一遍，照样抛错", async () => {
    const { mayHaveShared } = await import("../src/slack/plugin");
    for (const code of ["NETWORK_TIMEOUT", "SERVER_ERROR", "CANCELLED"]) {
      const err = slackError(code, "files.completeUpload: request timed out");
      expect(mayHaveShared(err)).toBe(true);
      const { client, calls } = fakeClient({ many: async () => Promise.reject(err) });
      const { plugin } = await started(client);
      await expect(plugin.send({ channel: "D1", ts: "1.0" }, "看图", false, false, images("a.png"))).rejects.toBe(err);
      expect(calls.filter((c) => c.startsWith("send") || c.startsWith("upload"))).toEqual([]);
      await plugin.stop();
    }
    expect(mayHaveShared(slackError("NETWORK_TIMEOUT", "file 1 of 1 (a.png): request to files.slack.com failed"))).toBe(false);
    expect(mayHaveShared(slackError("MSG_TOO_LONG", "too long"))).toBe(false);
  });

  it("删这条：图被 Slack 跟着消息删掉了（file_not_found）不算没删掉", async () => {
    const calls: string[] = [];
    const client = {
      ...fakeClient().client,
      chat: { send: async () => ({ channel: "D1", ts: "1.0" }), delete: async (o: { ts: string }) => void calls.push(`delete ${o.ts}`) },
      files: {
        upload: async () => ({}),
        delete: async (id: string) => {
          calls.push(`file ${id}`);
          if (id === "F1") throw new Error("files.delete: file_not_found");
          if (id === "F2") throw new Error("files.delete: cant_delete_file");
        },
      },
    };
    const { plugin } = await started(client);
    expect(await plugin.deleteSent("D1", ["9.0"], ["F1", "F2", "F3"])).toEqual(["F2：files.delete: cant_delete_file"]);
    expect(calls).toEqual(["delete 9.0", "file F1", "file F2", "file F3"]);
    await plugin.stop();
  });
});

describe("引擎：带图的回复发出去以后记下的落点", () => {
  // 在临时 CHIEF_HOME 里排一条带图的私信回复（面板上点发送、过了撤回期），引擎用假的 Slack 连接发。
  async function sendWith(client: unknown): Promise<{ h: string; reply: Reply; threads: string[] }> {
    const h = home();
    const ev = { id: 1, at: new Date().toISOString(), source: "slack", kind: "message.received", title: "Bob 的私信", url: null, from: "Bob", fromId: "U0BOB", text: "图呢", why: ["dm"], keys: [], reply: { channel: "D1", ts: "1.0" } };
    writeFileSync(join(h, "events.jsonl"), `${JSON.stringify(ev)}\n`);
    run(h, "", "cursor");
    run(h, KEY, "key", "set");
    writeFileSync(join(h, "drafts", "a.md"), "图在这");
    writeFileSync(join(h, "arch.png"), PNG);
    run(h, "", "reply", "add", "--event", "1", "--file", join(h, "drafts", "a.md"), "--image", join(h, "arch.png"));
    run(h, JSON.stringify({ key: KEY, how: "panel" }), "reply", "confirm", "1");
    const file = JSON.parse(readFileSync(join(h, "replies.json"), "utf8")) as { items: Reply[] };
    file.items[0]!.sendAt = new Date(Date.now() - 1000).toISOString();
    writeFileSync(join(h, "replies.json"), JSON.stringify(file));

    const before = process.env.CHIEF_HOME;
    process.env.CHIEF_HOME = h;
    try {
      const { Engine } = await import("../src/engine");
      const { plugin } = await started(client);
      const e = new Engine({ notify: () => {} });
      (e as unknown as { slack: unknown }).slack = plugin;
      await e.sendDue();
      await plugin.stop();
      const reply = (JSON.parse(readFileSync(join(h, "replies.json"), "utf8")) as { items: Reply[] }).items[0]!;
      const state = JSON.parse(readFileSync(join(h, "state.json"), "utf8")) as { threads: string[] };
      return { h, reply, threads: state.threads };
    } finally {
      if (before === undefined) delete process.env.CHIEF_HOME;
      else process.env.CHIEF_HOME = before;
    }
  }

  it("合成一条：落点是这一条和图（together），之后能改能删", async () => {
    const { client, calls } = fakeClient({ many: async (o) => ({ files: o.files.map(() => ({ id: "F9" })), ts: "55.0" }) });
    const { reply, threads } = await sendWith(client);
    expect(reply).toMatchObject({ status: "sent", posted: { source: "slack", channel: "D1", ts: ["55.0"], files: ["F9"], together: true } });
    expect(reply.error).toBeUndefined();
    // 私信默认直接回在对话里：这一条（连图）是对话里的顶层消息；署名行照常带上（你在面板上点的：confirmed）。
    expect(calls.filter((c) => c.startsWith("many") || c.startsWith("send") || c.startsWith("upload"))).toEqual([
      `many D1 顶层 图在这 [arch.png:image/png:${PNG.length}] ${JSON.stringify({ text: "🤖 agent reply · confirmed by {self}", review: "confirmed" })}`,
    ]);
    expect(threads).toContain("slack:D1:dm");
  });

  it("合成一条却没拿到 ts：照样算发出去了，不记落点（面板上不给改删）", async () => {
    const { client } = fakeClient({ many: async () => ({ files: [{ id: "F9" }] }) });
    const { reply } = await sendWith(client);
    expect(reply.status).toBe("sent");
    expect(reply.posted).toBeUndefined();
  });

  it("分开发、有图没发上：正文算发出去了，没发上的写在 error 里", async () => {
    const { client } = fakeClient();
    (client.files as { upload: unknown }).upload = async () => Promise.reject(new Error("file_uploads_disabled"));
    const { reply } = await sendWith(client);
    expect(reply).toMatchObject({ status: "sent", posted: { source: "slack", channel: "D1", ts: ["10.0"] } });
    expect(reply.posted).not.toHaveProperty("together");
    expect(reply.error).toContain("图没发上");
  });
});
