// 看起来做完了没有：引擎拿它交提醒给主会话（见 engine.ts 的 doneTick），面板拿它在卡片上标「可能做完了」「会话结束了」。
// 只提醒、不自己关：一件事往往比一个 PR、一个子项大，关不关由主会话核过、或你点「办完了」。
//   - maybe_done：没有开着的问题、没有待发出的回复，一天没动静，而且子项都办完了（或不做了），或者提到的 PR 都合了、关了。
//   - session_ended：做这件事的会话已经归档了，事情还挂着。

// 安静多久才算（进展、会话都没动静）。
export const QUIET_MS = 24 * 3600_000;

export interface DoneInput {
  status: string;
  snoozed: boolean;
  session?: string;
  // 最后有动静的时间：事情的 updatedAt 和会话最近的动静，取晚的。
  touched: string;
  items: { status: string }[];
  openAsks: number;
  waitingReplies: number;
  // 提到的 PR 现在的状态（merged / closed / open）。
  prs: { pr: string; state: string }[];
  archived: boolean;
}

export type DoneHint =
  | { kind: "maybe_done"; why: "items" | "prs"; prs: string[] }
  | { kind: "session_ended" };

export function doneHint(x: DoneInput, now = Date.now()): DoneHint | null {
  if (x.snoozed || (x.status !== "doing" && x.status !== "waiting_you" && x.status !== "waiting_others")) return null;
  const quiet = now - Date.parse(x.touched) >= QUIET_MS;
  if (quiet && x.openAsks === 0 && x.waitingReplies === 0) {
    const closed = (s: string) => s === "done" || s === "dropped";
    if (x.items.length > 0 && x.items.every((i) => closed(i.status)) && x.items.some((i) => i.status === "done")) return { kind: "maybe_done", why: "items", prs: [] };
    if (x.prs.length > 0 && x.prs.every((p) => p.state === "merged" || p.state === "closed")) return { kind: "maybe_done", why: "prs", prs: x.prs.map((p) => p.pr) };
  }
  if (x.session && x.archived) return { kind: "session_ended" };
  return null;
}
