// 看起来做完了的事情、会话已经归档的事情：交一条提醒给主会话，让它核过再关（判断在 shared/done.ts，面板也用）。
// 每件事每次只交一次：可能做完了的按事情最后更新的时间去重（主会话记了进展、一天后还是这样，会再来一次）；会话结束了的按会话去重。
import { doneHint, type DoneHint } from "./shared/done";
import { loadReplies, loadThings, paths, readJson, type ChiefEvent, type RefsFile, type Thing } from "./store";
import { snoozeDue } from "./snooze";

type Activity = Record<string, { at?: string; archived?: boolean }>;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function doneEvents(now = Date.now()): { event: Omit<ChiefEvent, "id">; dedupe: string }[] {
  const t = loadThings();
  const replies = loadReplies().items;
  const refs = readJson<Partial<RefsFile>>(paths().refs, {});
  const activity = readJson<Activity>(paths().activity, {});
  const out: { event: Omit<ChiefEvent, "id">; dedupe: string }[] = [];
  for (const x of t.things) {
    const a = x.session ? activity[x.session] : undefined;
    const touched = a?.at && a.at > x.updatedAt ? a.at : x.updatedAt;
    const hint = doneHint({
      status: x.status, snoozed: !!x.snooze && !snoozeDue(x, now), ...(x.session ? { session: x.session } : {}), touched,
      items: x.items ?? [],
      openAsks: t.asks.filter((q) => q.thing === x.id && q.status === "open").length,
      waitingReplies: replies.filter((r) => r.thing === x.id && (r.status === "pending" || r.status === "failed")).length,
      prs: (refs.links?.[`t${x.id}`] ?? []).flatMap((pr) => (refs.prs?.[pr] ? [{ pr, state: refs.prs[pr]!.state }] : [])),
      archived: a?.archived === true,
    }, now);
    if (hint) out.push({ event: hintEvent(x, hint, new Date(now)), dedupe: hint.kind === "maybe_done" ? `maybe-done:${x.id}:${x.updatedAt}` : `session-ended:${x.id}:${x.session}` });
  }
  return out;
}

export function hintEvent(x: Thing, hint: DoneHint, now: Date): Omit<ChiefEvent, "id"> {
  const name = `事情 #${x.id}「${clip(x.title, 40)}」`;
  const base = {
    at: now.toISOString(), source: "chief" as const, url: null, from: null, reply: {},
    keys: [...(x.keys ?? []), ...(x.session ? [x.session] : [])],
    affected: { asks: [], replies: [], things: [x.id] },
  };
  if (hint.kind === "maybe_done") {
    const why = hint.why === "items" ? "子项都办完了" : `提到的 PR 都合了或关了（${hint.prs.join("、")}）`;
    return {
      ...base, kind: "thing.maybe_done", why: [hint.why], title: `可能做完了：${x.title}`.slice(0, 200),
      text: `${name}看起来做完了：${why}；没有开着的问题和待发出，一天没动静。核一下：有会话就 send_message 问它是不是都做完了、还差什么；没会话就用 gh、acli 看现状。`
        + `做完了：chief thing update ${x.id} --status done，记上结果，说一句；还没完：chief thing update ${x.id} 记下还差什么。面板卡片上也标了「可能做完了」，用户可能先点了。这条 mark noted --thing ${x.id}。`,
    };
  }
  return {
    ...base, kind: "thing.session_ended", why: ["archived"], title: `会话结束了：${x.title}`.slice(0, 200),
    text: `${name}的会话 ${x.session} 已经归档，事情还挂着。看一眼现状：做完了就 chief thing update ${x.id} --status done；还要做的，chief ask add --thing ${x.id} 问用户要不要开新会话接着做，或者稍后再说。这条 mark noted --thing ${x.id}。`,
  };
}
