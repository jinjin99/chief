// chief session：不靠应用自带工具的会话操作。Claude App 里主会话直接用 App 的 start_session / send_message，用不到这个；
// Antigravity 里会话没有这些工具，主会话、工作会话跑 chief session，请求写进 session-requests.jsonl，sidecar 用 agentapi 去办，
// 结果写回 session-results/<请求号>.json，这里等它（最多 60 秒）再打印。
//   chief session start [--title T]   标准输入是新会话的第一句话（转交说明）；打印 {"session": "<编号>"}
//   chief session send <编号|hub>      标准输入是要发的话；hub 是主会话
//   chief session list                 最近动过的 Antigravity 会话（编号、最后动的时间、最后说的话）
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fail, flag, stdinRaw, title as titleOf } from "../args";
import { AG_SESSION, antigravityRecord, antigravityRoot } from "../hosts/antigravity";
import { ensureHome, paths } from "../store";

const MAX_MESSAGE = 20_000;
const WAIT_MS = 60_000;
const LIST_DAYS = 7;

export type SessionRequest = { id: string; at: string; op: "start" | "send"; to?: string; title?: string; text: string };
export type SessionResult = { ok: true; session?: string } | { ok: false; error: string };

export function requestSession(req: Omit<SessionRequest, "id" | "at">): string {
  ensureHome();
  const id = randomBytes(8).toString("hex");
  appendFileSync(paths().sessionRequests, `${JSON.stringify({ id, at: new Date().toISOString(), ...req })}\n`, { mode: 0o600 });
  return id;
}

async function waitResult(id: string): Promise<SessionResult | null> {
  const file = join(paths().sessionResults, `${id}.json`);
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    if (existsSync(file)) {
      try {
        const r = JSON.parse(readFileSync(file, "utf8")) as SessionResult;
        unlinkSync(file);
        return r;
      } catch {
        // 还没写完：再等一下。
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

export function listSessions(now = Date.now()): { session: string; at: string; last: string }[] {
  const brain = join(antigravityRoot(), "brain");
  if (!existsSync(brain)) return [];
  return readdirSync(brain)
    .filter((d) => AG_SESSION.test(d))
    .flatMap((d) => {
      const rec = antigravityRecord(d);
      return rec && now - Date.parse(rec.at) < LIST_DAYS * 86_400_000 ? [{ session: d, at: rec.at, last: rec.said.text.slice(0, 200) }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

export async function session(args: string[]): Promise<void> {
  const sub = args.shift();
  if (sub === "list") {
    process.stdout.write(`${JSON.stringify(listSessions(), null, 2)}\n`);
    return;
  }
  if (sub !== "start" && sub !== "send") fail("用法：chief session start [--title T] | send <会话编号|hub> | list（要发的话从标准输入给）");
  const to = sub === "send" ? args[0] : undefined;
  if (sub === "send" && (to === undefined || (to !== "hub" && !AG_SESSION.test(to)))) fail("chief session send 后面写会话编号（Antigravity 的会话编号）或 hub");
  const t = titleOf(flag(args, "--title"));
  const text = (await stdinRaw(MAX_MESSAGE + 1)).trim();
  if (text === "") fail("要发的话从标准输入给");
  if (text.length > MAX_MESSAGE) fail(`一次最多 ${MAX_MESSAGE} 个字`);
  mkdirSync(paths().sessionResults, { recursive: true, mode: 0o700 });
  const id = requestSession({ op: sub, ...(to ? { to } : {}), ...(t ? { title: t } : {}), text });
  const r = await waitResult(id);
  if (r === null) fail("60 秒没办成：Antigravity 里的 chief sidecar 没在跑？（Antigravity 的设置里开 chief 的 sidecar）");
  if (!r.ok) fail(`没办成：${r.error}`);
  process.stdout.write(`${JSON.stringify(sub === "start" ? { session: r.session ?? null } : { sent: true })}\n`);
}

// 请求放了一天还没人办的、结果没人来拿的：清掉（sidecar 每次起来时调）。
export function pruneSessionFiles(now = Date.now()): void {
  const dir = paths().sessionResults;
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (now - statSync(p).mtimeMs > 86_400_000) unlinkSync(p);
  }
}
