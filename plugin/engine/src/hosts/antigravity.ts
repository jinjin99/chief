// Antigravity 的会话动静：每个会话在 ~/.gemini/antigravity/brain/<会话编号>/.system_generated/logs/transcript.jsonl
// 记一行一步（source / type / status / created_at / content）。这里只读不写，读法和 activity.ts 读 Claude App 的记录对应。
// 读不到的：会话标题（在 App 自己的数据库里）、归档没有、停在等你点的框上没有。
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Antigravity 的会话编号是 UUID（Claude App 的是 local_…）。
export const AG_SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAIL_BYTES = 256 * 1024;

export function antigravityRoot(): string {
  return process.env.CHIEF_ANTIGRAVITY_DIR ?? join(homedir(), ".gemini", "antigravity");
}

export function transcriptOf(id: string, full = false): string {
  return join(antigravityRoot(), "brain", id, ".system_generated", "logs", full ? "transcript_full.jsonl" : "transcript.jsonl");
}

export type Step = { step_index?: number; source?: string; type?: string; status?: string; created_at?: string; content?: string; tool_calls?: { name?: string; args?: Record<string, unknown> }[] };

export function tailSteps(file: string, bytes = TAIL_BYTES): Step[] {
  if (!existsSync(file)) return [];
  const size = statSync(file).size;
  const len = Math.min(size, bytes);
  const buf = Buffer.alloc(len);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf8").split("\n").flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l) as Step] : [];
    } catch {
      return [];
    }
  });
}

export interface AgRecord {
  at: string;
  size: number;
  said: { text: string; at: string | null };
}

// 会话最后一次有动静的时间、记录多大、最后说的一段话。没有这个会话就是 null。
export function antigravityRecord(id: string): AgRecord | null {
  if (!AG_SESSION.test(id)) return null;
  const file = transcriptOf(id);
  if (!existsSync(file)) return null;
  const st = statSync(file);
  const steps = tailSteps(file);
  let said: AgRecord["said"] = { text: "", at: null };
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!;
    if (s.source === "MODEL" && s.type === "PLANNER_RESPONSE" && s.content?.trim()) {
      said = { text: s.content.trim().replace(/[ \t]+/g, " ").slice(0, 1200), at: s.created_at ?? null };
      break;
    }
  }
  const lastAt = steps.at(-1)?.created_at;
  return { at: lastAt ?? new Date(st.mtimeMs).toISOString(), size: st.size, said };
}
