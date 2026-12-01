// 事情和要你定的：chief thing / ask / board。
import { MAX_TEXT, SESSION, fail, flag, num, oneLine, oops, plainOnly, stdinText, title } from "../args";
import { KEY } from "../keys";
import { msg } from "../messages";
import { serviceState } from "../launchd";
import { MAX_LOG, loadDispatch, loadReplies, loadThings, paths, readEvents, updateJson, updateReplies, type Ask, type Thing, type ThingItem, type ThingsFile } from "../store";
import { parseUntil } from "../snooze";
import { recordFinish } from "../undo";
import { eventById, hubAlive } from "./events";

// 给人看的本地时间：11/24 09:00。
function localTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const THING_STATUSES = ["doing", "waiting_you", "waiting_others", "done", "dropped"] as const;


export const ITEM_STATUSES = ["doing", "waiting_others", "done", "dropped"] as const;

// 一件事最多挂多少个子项。
const MAX_ITEMS = 50;

// 标准输入 JSON 里的子项：{"id": 子项号（改已有的）, "title": 标题（新加的；没给 id 时按标题对上已有的）, "status", "progress", "result"}。
type ItemReport = { id?: number; title?: string; status?: ThingItem["status"]; progress?: string; result?: string };

function itemReports(j: Record<string, unknown>): ItemReport[] {
  const list = j.items !== undefined ? j.items : j.item !== undefined ? [j.item] : [];
  if (!Array.isArray(list)) fail("items 要是数组：[{\"title\", \"status\", \"progress\", \"result\"}]");
  return list.map((v) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) fail("每个子项要是 {\"id\" 或 \"title\", \"status\", \"progress\", \"result\"}");
    const o = v as Record<string, unknown>;
    const r: ItemReport = {};
    if (o.id !== undefined) {
      if (typeof o.id !== "number" || !Number.isInteger(o.id) || o.id < 1) fail("子项的 id 是正整数");
      r.id = o.id;
    }
    if (o.status !== undefined) {
      if (!ITEM_STATUSES.includes(o.status as ThingItem["status"])) fail(`子项的 status 是 ${ITEM_STATUSES.join("|")} 之一（要你定的问题挂在整件事上）`);
      r.status = o.status as ThingItem["status"];
    }
    for (const k of ["title", "progress", "result"] as const) {
      if (o[k] === undefined) continue;
      if (typeof o[k] !== "string") fail(`子项的 ${k} 要是字符串`);
      const s = (o[k] as string).trim();
      if (s) r[k] = k === "title" ? oneLine(s, 120) : stripReportHead(s).slice(0, MAX_TEXT);
    }
    if (r.id === undefined && !r.title) fail("子项要有 id（改已有的）或 title（新加，或按标题对上已有的）");
    plainOnly(r.title, "子项标题", { title: true });
    plainOnly(r.progress, "子项进展");
    plainOnly(r.result, "子项结果");
    return r;
  });
}

// 把子项的变化记到事情上：改已有的或新加，进展和结果也进事情的历史。返回动过的子项。
function applyItems(x: Thing, reports: ItemReport[], at: string): ThingItem[] {
  const touched: ThingItem[] = [];
  for (const r of reports) {
    const items = (x.items ??= []);
    let it = r.id !== undefined ? items.find((y) => y.id === r.id) ?? oops(`事情 ${x.id} 没有子项 ${r.id}`) : items.find((y) => y.title === r.title);
    if (!it) {
      if (items.length >= MAX_ITEMS) oops(`事情 ${x.id} 的子项满 ${MAX_ITEMS} 个了：办完、不做了的不用再记，或者另记一件事`);
      it = { id: items.reduce((m, y) => Math.max(m, y.id), 0) + 1, title: r.title!, status: "doing", updatedAt: at };
      items.push(it);
      x.log.push({ at, text: `加了子项「${it.title}」` });
    } else if (r.id !== undefined && r.title) it.title = r.title;
    if (r.status && r.status !== it.status) {
      it.status = r.status;
      if (r.status === "done" || r.status === "dropped") x.log.push({ at, text: `「${it.title}」${r.status === "done" ? "办完了" : "不做了"}` });
    }
    if (r.progress) {
      it.progress = r.progress;
      x.log.push({ at, text: `「${it.title}」${r.progress}` });
    }
    if (r.result) {
      it.results = [...(it.results ?? []), r.result].slice(-20);
      x.log.push({ at, text: `「${it.title}」结果：${r.result}` });
    }
    it.updatedAt = at;
    touched.push(it);
  }
  x.log = x.log.slice(-MAX_LOG);
  return touched;
}

export function thingStatus(text: string | null): Thing["status"] | null {
  if (text === null) return null;
  if (!THING_STATUSES.includes(text as Thing["status"])) fail(`--status 是 ${THING_STATUSES.join("|")} 之一`);
  return text as Thing["status"];
}

export const EMPTY_THINGS: ThingsFile = { nextThing: 1, nextAsk: 1, things: [], asks: [] };

// 锁着改 things.json；fn 里出错 throw，出来再报。
export function updateThings<T>(fn: (t: ThingsFile) => T): T {
  return updateJson<ThingsFile, T>(paths().things, { ...EMPTY_THINGS, things: [], asks: [] }, fn);
}

// 工作会话的汇报原样抄进来时带着的开头（「chief 进展 #12」：…），记的时候去掉。
const REPORT_HEAD = /^[「"]?chief\s*(?:进展|完成|要你定|回复)\s*#?\s*\d*[」"]?\s*[：:]?\s*/i;

export function stripReportHead(text: string): string {
  return text.replace(REPORT_HEAD, "");
}

// chief thing merge <事情> --into <事情>：前一件并进后一件，成为它的一个子项（状态、进展、结果带过去，它自己的子项也挪过去）；
// 问题、回复、键、事件、历史都挪到后一件上。前一件标成办完了，结果写并进了哪件。
function merge(from: number, into: number): { into: number; item: number } {
  const at = new Date().toISOString();
  const out = updateThings((t) => {
    const x = t.things.find((y) => y.id === from) ?? oops(`没有事情 ${from}`);
    const y = t.things.find((z) => z.id === into) ?? oops(`没有事情 ${into}`);
    if (x.id === y.id) oops("不能并进自己");
    if (x.status === "done" || x.status === "dropped") oops(`事情 ${from} 已经${x.status === "done" ? "办完了" : "不做了"}，不用并`);
    if (y.status === "done" || y.status === "dropped") oops(`事情 ${into} 已经${y.status === "done" ? "办完了" : "不做了"}，并不进去`);
    const items = (y.items ??= []);
    if (items.length + 1 + (x.items ?? []).length > MAX_ITEMS) oops(`事情 ${into} 的子项会超过 ${MAX_ITEMS} 个`);
    let next = items.reduce((m, z) => Math.max(m, z.id), 0) + 1;
    const item: ThingItem = {
      id: next++, title: x.title, status: x.status === "waiting_others" ? "waiting_others" : "doing", updatedAt: x.updatedAt,
      ...(x.progress ? { progress: x.progress } : {}), ...(x.results?.length ? { results: x.results } : {}),
    };
    items.push(item);
    for (const z of x.items ?? []) items.push({ ...z, id: next++ });
    for (const a of t.asks) if (a.thing === x.id) a.thing = y.id;
    y.keys = [...new Set([...(y.keys ?? []), ...(x.keys ?? [])])];
    if (y.keys.length === 0) delete y.keys;
    y.events = [...new Set([...y.events, ...x.events])];
    if (!y.due && x.due) y.due = x.due;
    if (t.asks.some((a) => a.thing === y.id && a.status === "open")) y.status = "waiting_you";
    y.log = [...y.log, ...x.log.map((l) => ({ at: l.at, text: `「${x.title}」${l.text}` })), { at, text: `并进了「${x.title}」` }]
      .sort((a, b) => a.at.localeCompare(b.at)).slice(-MAX_LOG);
    y.updatedAt = at;
    x.status = "done";
    delete x.snooze;
    x.results = [...(x.results ?? []), `并进了「${y.title}」`].slice(-20);
    x.log = [...x.log, { at, text: `并进了「${y.title}」` }].slice(-MAX_LOG);
    x.updatedAt = at;
    return { into: y.id, item: item.id };
  });
  updateReplies((r) => {
    for (const x of r.items) if (x.thing === from) x.thing = into;
  });
  return out;
}

export async function thing(args: string[]): Promise<void> {
  const sub = args.shift();
  if (sub === "merge") {
    const from = num(args.shift(), "事情号");
    const into = num(flag(args, "--into") ?? fail("chief thing merge <事情> --into <事情>"), "--into ");
    process.stdout.write(`${JSON.stringify(merge(from, into))}\n`);
    return;
  }
  if (sub === "list") {
    const all = args.includes("--all");
    process.stdout.write(`${JSON.stringify(loadThings().things.filter((x) => all || (x.status !== "done" && x.status !== "dropped")), null, 2)}\n`);
    return;
  }
  // chief thing find <键或会话编号...>：还没做完的事情里，键或会话对得上的（新消息、会话的新进展归到哪件事用）。
  if (sub === "find") {
    const want = new Set(args);
    const hits = loadThings().things.filter((x) => x.status !== "done" && x.status !== "dropped" && ((x.keys ?? []).some((k) => want.has(k)) || (x.session !== undefined && want.has(x.session))));
    process.stdout.write(`${JSON.stringify(hits)}\n`);
    return;
  }
  // chief thing snooze T --until <时间>：稍后再说，到点引擎叫醒它、交给主会话（见 snooze.ts）。chief thing wake T：现在就拿出来。
  if (sub === "snooze" || sub === "wake") {
    const id = num(args.shift(), "事情号");
    const untilText = sub === "snooze" ? flag(args, "--until") ?? fail("要 --until <时间>：2h、1d、tomorrow 09:00、明天9点、下周一、2026-11-30 15:00") : null;
    const until = untilText === null ? null : parseUntil(untilText) ?? fail(`--until 看不懂，或者不在以后：${oneLine(untilText, 60)}（写 2h、1d、tomorrow 09:00、明天9点、下周一、2026-11-30 15:00）`);
    const at = new Date().toISOString();
    const out = updateThings((t) => {
      const x = t.things.find((y) => y.id === id) ?? oops(`没有事情 ${id}`);
      if (until) {
        if (x.status === "done" || x.status === "dropped") oops(`事情 ${id} 已经${x.status === "done" ? "办完了" : "不做了"}，不用稍后再说`);
        x.snooze = { until: until.toISOString(), at };
        x.log = [...x.log, { at, text: `稍后再说：${localTime(until)} 再拿出来` }].slice(-MAX_LOG);
      } else {
        if (!x.snooze) oops(`事情 ${id} 没有在稍后再说`);
        delete x.snooze;
        x.log = [...x.log, { at, text: "提前拿出来了" }].slice(-MAX_LOG);
      }
      return { id: x.id, ...(until ? { until: until.toISOString(), local: localTime(until) } : { woke: true }) };
    });
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return;
  }
  const session = flag(args, "--session");
  if (session !== null && !SESSION.test(session)) fail("会话编号只能是字母、数字、_ 和 -");
  const status = thingStatus(flag(args, "--status"));
  const eventFlag = flag(args, "--event");
  const event = eventFlag === null ? null : eventById(num(eventFlag, "--event ")).id;
  const titleText = title(flag(args, "--title"));
  const origin = args.includes("--import") ? "import" as const : "chief" as const;
  if (args.includes("--import")) args.splice(args.indexOf("--import"), 1);
  const keys: string[] = [];
  for (let k = flag(args, "--key"); k !== null; k = flag(args, "--key")) {
    if (!KEY.test(k)) fail(`键里有不支持的字符：${oneLine(k, 80)}`);
    keys.push(k);
  }
  const dueFlag = flag(args, "--due");
  if (dueFlag !== null && dueFlag !== "none" && !/^\d{4}-\d{2}-\d{2}$/.test(dueFlag)) fail("--due 写成 YYYY-MM-DD，清掉写 none");
  const id = sub === "update" ? num(args.shift(), "事情号") : null;
  // 先读完标准输入，再拿锁：锁只在读改写那一下。
  // 标准输入可以是一句进展，也可以是 JSON：{"progress": 做到哪了, "next": 下一步, "blocker": 卡在哪（空字符串 = 不卡了）, "result": 一条结果,
  //   "item" / "items": 子项（见 ItemReport）}。
  const raw = await stdinText();
  let report: { progress?: string; next?: string; blocker?: string; result?: string } = {};
  let items: ItemReport[] = [];
  if (raw.startsWith("{")) {
    let j: Record<string, unknown> = {};
    try {
      j = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      fail("标准输入的 JSON 看不懂：{\"progress\", \"next\", \"blocker\", \"result\", \"items\"}");
    }
    for (const k of ["progress", "next", "blocker", "result"] as const) if (typeof j[k] === "string") report[k] = (j[k] as string).trim().slice(0, MAX_TEXT);
    items = itemReports(j);
  } else if (raw) report = { progress: raw };
  if (report.progress) report.progress = stripReportHead(report.progress);
  plainOnly(titleText, "标题", { title: true });
  plainOnly(report.progress, "进展");
  plainOnly(report.next, "下一步");
  plainOnly(report.blocker, "卡在哪");
  plainOnly(report.result, "结果");
  const text = report.progress ?? "";
  const at = new Date().toISOString();
  if (sub === "add") {
    if (!titleText) fail("要 --title");
    const newId = updateThings((t) => {
      const x: Thing = {
        id: t.nextThing++, title: titleText, status: status ?? "doing", progress: text,
        events: event !== null ? [event] : [], updatedAt: at, log: text ? [{ at, text }] : [], origin,
        ...(report.next ? { next: report.next } : {}), ...(report.blocker ? { blocker: report.blocker } : {}),
        ...(report.result ? { results: [report.result] } : {}), ...(dueFlag && dueFlag !== "none" ? { due: dueFlag } : {}),
        ...(keys.length > 0 ? { keys } : {}), ...(session ? { session } : {}),
      };
      applyItems(x, items, at);
      t.things.push(x);
      return x.id;
    });
    process.stdout.write(`${newId}\n`);
    return;
  }
  if (sub === "update" && id !== null) {
    const out = updateThings((t) => {
      const x = t.things.find((y) => y.id === id) ?? oops(`没有事情 ${id}`);
      // 标成办完了、不做了：记下原来的状态，能撤回（chief undo）。
      const was = (status === "dropped" || status === "done") && x.status !== "dropped" && x.status !== "done" ? x.status : null;
      if (status) x.status = status;
      if (status === "done" || status === "dropped") {
        delete x.snooze;
        // 事情办完、不做了：它还开着的问题不用再问了，撤掉（撤回「不做了」时这些会一起回来）。
        for (const a of t.asks) {
          if (a.thing !== x.id || a.status !== "open") continue;
          a.status = "withdrawn";
          a.reason = status === "done" ? msg().askThingDone : msg().askThingDropped;
          a.closedAt = at;
        }
      }
      if (session) x.session = session;
      if (titleText) x.title = titleText;
      if (event !== null && !x.events.includes(event)) x.events.push(event);
      if (keys.length > 0) x.keys = [...new Set([...(x.keys ?? []), ...keys])];
      if (text) {
        x.progress = text;
        // 和上一条一模一样的不再记一遍。
        if (x.log.at(-1)?.text !== text) x.log = [...x.log, { at, text }].slice(-MAX_LOG);
      }
      const moved = applyItems(x, items, at);
      // 只报了子项的进展：卡片上那一行跟着换成它，不然一直显示旧的。
      const said = moved.filter((y) => y.progress && y.updatedAt === at).at(-1);
      if (!text && said) x.progress = `「${said.title}」${said.progress}`;
      if (report.next) x.next = report.next;
      else if (report.next === "") delete x.next;
      if (report.blocker !== undefined) {
        if (report.blocker) {
          x.blocker = report.blocker;
          x.log = [...x.log, { at, text: `卡住：${report.blocker}` }].slice(-MAX_LOG);
        } else delete x.blocker;
      }
      if (report.result) {
        x.results = [...(x.results ?? []), report.result].slice(-20);
        x.log = [...x.log, { at, text: `结果：${report.result}` }].slice(-MAX_LOG);
      }
      if (dueFlag === "none") delete x.due;
      else if (dueFlag) x.due = dueFlag;
      x.updatedAt = at;
      return { finished: was === null ? null : { thing: { id: x.id, title: x.title }, was, how: status as "done" | "dropped" }, items: moved.map((y) => ({ id: y.id, title: y.title, status: y.status })) };
    });
    if (out.finished) recordFinish(at, out.finished.thing, out.finished.was, out.finished.how);
    if (out.items.length > 0) process.stdout.write(`${JSON.stringify({ items: out.items })}\n`);
    return;
  }
  fail("chief thing add|update|list|find|snooze|wake|merge");
}

// 问题里列了好几问（「1. … 2. …」）：一个问题只问一件事，面板上每件各有自己的按钮。
// 编号后面要跟标点、标点后面不是数字（「1.0 还是 2.0」不算）。
export function manyQuestions(text: string): boolean {
  if ((text.match(/(^|\n)\s*\d+[.)、]\s/g) ?? []).length >= 2) return true;
  let next = 1;
  for (const m of text.matchAll(/(^|[\s：:；;？?。，,])([1-9])(?!\d)[.、．)）](?!\d)/g)) if (Number(m[2]) === next) next++;
  return next > 2;
}

// 关掉一个问题之后：事情没有别的开着的问题了，就不再是「等你定」。
function settle(t: ThingsFile, thingId: number): Thing | undefined {
  const x = t.things.find((y) => y.id === thingId);
  if (x && x.status === "waiting_you" && !t.asks.some((y) => y.thing === x.id && y.status === "open")) x.status = "doing";
  return x;
}

// 问题挂着的回复（ask add --reply R）有了结果：问题跟着关掉，不用你再去答一个已经办了的问题。
//   sent：你发了（或规矩发了）→ 记成答了；dropped / redo：不发了、让它重写了 → 撤掉（重写好了主会话会挂到新稿上再问）。
//   undo：发送撤回了 → 因为发了才关掉的问题重新打开。
export function settleReplyAsks(replyId: number, how: "sent" | "dropped" | "redo" | "undo"): void {
  const at = new Date().toISOString();
  updateThings((t) => {
    const touched = new Set<number>();
    for (const a of t.asks) {
      if (a.reply !== replyId) continue;
      if (how === "undo") {
        if (a.status !== "answered" || a.answer !== msg().askReplySent) continue;
        a.status = "open";
        delete a.answer;
        delete a.closedAt;
        const x = t.things.find((y) => y.id === a.thing);
        if (x && x.status !== "done" && x.status !== "dropped") x.status = "waiting_you";
        continue;
      }
      if (a.status !== "open") continue;
      if (how === "sent") {
        a.status = "answered";
        a.answer = msg().askReplySent;
      } else {
        a.status = "withdrawn";
        a.reason = how === "dropped" ? msg().askReplyDropped : msg().askReplyRedo;
      }
      a.closedAt = at;
      touched.add(a.thing);
    }
    for (const id of touched) settle(t, id);
  });
}

// approve 发出去了：只为这次 approve 记的事情（没有会话、没有开着的问题）就办完了，不挂在进度里。
export function approveDone(thingId: number, ref: string): void {
  const at = new Date().toISOString();
  updateThings((t) => {
    const x = t.things.find((y) => y.id === thingId);
    if (!x || x.session || x.status === "done" || x.status === "dropped") return;
    if (t.asks.some((a) => a.thing === x.id && a.status === "open")) return;
    const result = msg().approveDone(ref);
    x.status = "done";
    x.results = [...(x.results ?? []), result].slice(-20);
    x.log = [...x.log, { at, text: result }].slice(-MAX_LOG);
    x.updatedAt = at;
  });
}

export async function ask(args: string[]): Promise<void> {
  const sub = args.shift();
  if (sub === "list") {
    const thingFlag = flag(args, "--thing");
    const only = thingFlag === null ? null : num(thingFlag, "--thing ");
    process.stdout.write(`${JSON.stringify(loadThings().asks.filter((a) => a.status === "open" && (only === null || a.thing === only)), null, 2)}\n`);
    return;
  }
  if (sub === "add") {
    const thingId = num(flag(args, "--thing") ?? undefined, "--thing ");
    const replyFlag = flag(args, "--reply");
    const replyId = replyFlag === null ? null : num(replyFlag, "--reply ");
    let body: { question?: unknown; suggest?: unknown };
    try {
      body = JSON.parse(await stdinText()) as typeof body;
    } catch {
      fail("标准输入要是 JSON：{\"question\": \"…\", \"suggest\": \"…\"}");
    }
    if (typeof body.question !== "string" || !body.question.trim()) fail("question 不能空");
    const question = body.question.trim().slice(0, MAX_TEXT);
    const suggest = typeof body.suggest === "string" ? body.suggest.trim().slice(0, MAX_TEXT) : "";
    // 要提待发出里的哪条回复：用 --reply 挂上，面板在卡片上显示那条的摘要，不用在问题里写回复号。
    const hint = "要提待发出里的某条回复，用 --reply R 把它挂在这个问题上，面板会在卡片上显示那条的摘要。";
    if (manyQuestions(question)) fail("一个问题只问一件事：几件要定的分几次 chief ask add，每次一问一个建议（面板上每个问题各有照办、不同意、不用问了）。背景相同就各写一句，不用重复整段。");
    plainOnly(question, "问题（question）", {}, hint);
    plainOnly(suggest, "建议（suggest）", {}, hint);
    if (replyId !== null && !loadReplies().items.some((r) => r.id === replyId)) fail(`没有回复 ${replyId}`);
    const newId = updateThings((t) => {
      const x = t.things.find((y) => y.id === thingId) ?? oops(`没有事情 ${thingId}`);
      const a: Ask = { id: t.nextAsk++, thing: x.id, question, suggest, status: "open", at: new Date().toISOString(), ...(replyId !== null ? { reply: replyId } : {}) };
      t.asks.push(a);
      x.status = "waiting_you";
      // 稍后再说的事情来了新问题：要你定的不能等，拿出来。
      delete x.snooze;
      x.updatedAt = a.at;
      return a.id;
    });
    process.stdout.write(`${newId}\n`);
    return;
  }
  // chief ask show Q：一个问题，答没答过都看得到（面板上答了以后，主会话凭它转告会话）。
  if (sub === "show") {
    const id = num(args.shift(), "问题号");
    const a = loadThings().asks.find((y) => y.id === id) ?? oops(`没有问题 ${id}`);
    process.stdout.write(`${JSON.stringify(a, null, 2)}\n`);
    return;
  }
  if (sub === "answer") {
    const id = num(args.shift(), "问题号");
    const answer = await stdinText();
    if (!answer) fail("回答是空的");
    const out = updateThings((t) => {
      const a = t.asks.find((y) => y.id === id) ?? oops(`没有问题 ${id}`);
      if (a.status !== "open") oops(`问题 ${id} 已经答过了`);
      a.status = "answered";
      a.answer = answer;
      a.closedAt = new Date().toISOString();
      const x = settle(t, a.thing);
      return { ask: a.id, thing: a.thing, session: x?.session ?? null, reply: a.reply ?? null };
    });
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return;
  }
  // chief ask dismiss Q：你在面板上点了「不用问了」：这件不做，也不再问。
  // chief ask withdraw Q（标准输入：为什么）：主会话发现问题不成立了（分支已经合了、对方已经回了），撤掉，面板上当天留一行灰字。
  if (sub === "dismiss" || sub === "withdraw") {
    const id = num(args.shift(), "问题号");
    const reason = sub === "withdraw" ? await stdinText() : "";
    if (sub === "withdraw") {
      if (!reason) fail("标准输入写为什么撤掉（一句话，面板上会显示）");
      plainOnly(reason, "撤掉的原因");
    }
    const out = updateThings((t) => {
      const a = t.asks.find((y) => y.id === id) ?? oops(`没有问题 ${id}`);
      if (a.status !== "open") oops(`问题 ${id} 已经${a.status === "answered" ? "答过了" : "关了"}`);
      a.status = sub === "dismiss" ? "dismissed" : "withdrawn";
      a.closedAt = new Date().toISOString();
      if (reason) a.reason = reason.slice(0, 200);
      const x = settle(t, a.thing);
      return { ask: a.id, thing: a.thing, session: x?.session ?? null };
    });
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return;
  }
  // chief ask reopen Q：撤回你的回答（或「不用问了」），问题回到等你定。
  if (sub === "reopen") {
    const id = num(args.shift(), "问题号");
    const out = updateThings((t) => {
      const a = t.asks.find((y) => y.id === id) ?? oops(`没有问题 ${id}`);
      if (a.status !== "answered" && a.status !== "dismissed") oops(`问题 ${id} 现在不是你答过的，不用撤回`);
      const x = t.things.find((y) => y.id === a.thing);
      if (!x || x.status === "done" || x.status === "dropped") oops(`问题 ${id} 那件事已经${x?.status === "done" ? "办完了" : "不做了"}，撤不回`);
      const was = a.answer ?? null;
      a.status = "open";
      delete a.answer;
      delete a.closedAt;
      x.status = "waiting_you";
      x.updatedAt = new Date().toISOString();
      return { ask: a.id, thing: a.thing, session: x.session ?? null, was };
    });
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return;
  }
  fail("chief ask add|list|show|answer|dismiss|withdraw|reopen");
}

// 面板也直接读文件；这个给消息中心和终端看一眼用。
export async function board(): Promise<void> {
  const svc = await serviceState();
  const dispatch = loadDispatch();
  const evts = readEvents();
  const t = loadThings();
  const unhandled = evts.filter((e) => !dispatch[e.id]);
  process.stdout.write(`${JSON.stringify({
    engine: svc.running ? "running" : svc.loaded ? "stopped" : "missing",
    hub: hubAlive(),
    unhandled: unhandled.length,
    unhandledMaxId: unhandled.reduce((m, e) => Math.max(m, e.id), 0),
    asks: t.asks.filter((a) => a.status === "open").length,
    live: t.things.filter((x) => x.status === "doing" || x.status === "waiting_you" || x.status === "waiting_others").length,
    snoozed: t.things.filter((x) => x.snooze && x.status !== "done" && x.status !== "dropped").length,
    replies: loadReplies().items.filter((r) => r.status === "pending" || r.status === "failed").length,
  })}\n`);
}
