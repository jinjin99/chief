// chief 在 Antigravity 里的 sidecar（App 托管的后台进程，崩了自己重启）。做四件事：
//   面板：用网页版运行时（../web）原样跑 plugin/hooks，开在侧边栏。
//   叫醒主会话：认出主会话（会话记录里最近跑过 chief hub open 的那个），替它挂 chief events --follow，新事件攒几秒发一条消息过去。
//   办会话请求：chief session start / send 写的请求，用 agentapi 去开会话、发消息，结果写回去。
//   核对「你说了发」：主会话的记录里你敲的话（USER_INPUT）记下来，主会话跑了 chief reply ask-confirm 就让面板带钥匙去核对。
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { registerHooks } from 'node:module'

const here = import.meta.dirname
const shim = new URL('../web/claude-code.ts', import.meta.url).href
registerHooks({ resolve: (spec, ctx, next) => (spec === 'claude-code' ? { url: shim, shortCircuit: true } : next(spec, ctx)) })
await import(shim)
const { createRuntime } = await import('../web/runtime.ts')
const { serve } = await import('../web/server.ts')
const { AG_SESSION, antigravityRoot, tailSteps, transcriptOf } = await import('../../engine/src/hosts/antigravity.ts')
const { defaultHomeOf, layoutOf, topOf } = await import('../../engine/src/shared/paths.ts')

const env = process.env
const files = layoutOf(env.CHIEF_HOME ?? defaultHomeOf(homedir()), topOf(env.CHIEF_HOME ?? defaultHomeOf(homedir()), homedir()))
const chief = join(files.home, 'bin', 'chief')
const dataDir = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ?? join(here, '.data')
mkdirSync(dataDir, { recursive: true, mode: 0o700 })

const BATCH_MS = 3_000
const SCAN_MS = 5_000
const REQUEST_MS = 500
// 一条消息最多带多少字的事件：再多的下一条接着发。
const MAX_MESSAGE = 12_000

const log = (s: string) => console.log(`[chief] ${new Date().toISOString()} ${s}`)

// ── agentapi：直接调 App 给的可执行文件，参数一个个传，不经过 shell。

function agentapi(args: string[]): Promise<Record<string, unknown>> {
  const exe = env.ANTIGRAVITY_AGENTAPI_EXE
  const file = exe ?? 'agentapi'
  const argv = exe ? ['agentapi', ...args] : args
  return new Promise((ok, fail) => {
    execFile(file, argv, { env, maxBuffer: 4 * 1024 * 1024, timeout: 60_000 }, (error, stdout) => {
      if (error) return fail(error)
      try {
        const out = stdout.trim() ? (JSON.parse(stdout) as Record<string, unknown>) : {}
        if (typeof out.error === 'string') return fail(new Error(out.error))
        ok(out)
      } catch (e) {
        fail(e as Error)
      }
    })
  })
}

async function sendTo(conversation: string, text: string) {
  await agentapi(['send-message', conversation, text])
}

async function startConversation(text: string, title?: string): Promise<string> {
  const out = await agentapi(['new-conversation', ...(title ? [`--title=${title}`] : []), text])
  const id = (out.response as { newConversation?: { conversationId?: string } } | undefined)?.newConversation?.conversationId
  if (!id || !AG_SESSION.test(id)) throw new Error('App 没给新会话的编号')
  return id
}

// ── 认出主会话：最近跑过 chief hub open 的会话。

type Step = ReturnType<typeof tailSteps>[number]
const HUB_OPEN = /(^|[\s/;&|])chief hub open\b/

let hub: string | null = null
// 主会话最近一次跑 chief hub open 的时间；被别处接手、被你叫停时记下当时的这个时间，之后要有更新的 open 才再接手。
let hubAt = ''
// 记在 sidecar 自己的数据目录里：重启以后不会又去抢。
const yieldFile = join(dataDir, 'yielded.json')
let yieldedAt = (() => {
  try {
    return String((JSON.parse(readFileSync(yieldFile, 'utf8')) as { at?: unknown }).at ?? '')
  } catch {
    return ''
  }
})()

function commandsOf(s: Step): string[] {
  return (s.tool_calls ?? []).flatMap(tc => (tc.name === 'run_command' && typeof tc.args?.CommandLine === 'string' ? [tc.args.CommandLine] : []))
}

// 每个会话记录读过一次就记下结果，文件没变不再读。
const scanned = new Map<string, { m: number; at: string | null }>()

function findHub(): { d: string; at: string } | null {
  const brain = join(antigravityRoot(), 'brain')
  if (!existsSync(brain)) return null
  let best: { d: string; at: string } | null = null
  for (const d of readdirSync(brain)) {
    if (!AG_SESSION.test(d)) continue
    const file = transcriptOf(d, true)
    if (!existsSync(file)) continue
    const m = statSync(file).mtimeMs
    let hit = scanned.get(d)
    if (!hit || hit.m !== m) {
      let at: string | null = null
      for (const s of tailSteps(file, 2 * 1024 * 1024)) {
        if (s.created_at && commandsOf(s).some(c => HUB_OPEN.test(c)) && (!at || s.created_at > at)) at = s.created_at
      }
      hit = { m, at }
      scanned.set(d, hit)
    }
    if (hit.at && (!best || hit.at > best.at)) best = { d, at: hit.at }
  }
  return best
}

// ── 叫醒主会话：替它挂 chief events --follow，新事件攒一会儿发一条消息。

let follower: ChildProcess | null = null
let followFor: string | null = null
let pending: string[] = []
let flushTimer: NodeJS.Timeout | null = null

async function flush() {
  flushTimer = null
  if (!hub || pending.length === 0) return
  let batch = ''
  const take: string[] = []
  for (const l of pending) {
    if (take.length > 0 && batch.length + l.length > MAX_MESSAGE) break
    take.push(l)
    batch += `${l}\n`
  }
  try {
    await sendTo(hub, `chief：来了 ${take.length} 条新消息（和 Monitor 一样一行一条 JSON），照 chief 消息中心的规矩处理，处理完照常 chief cursor：\n${batch}`)
    pending = pending.slice(take.length)
  } catch (error) {
    log(`没发到主会话：${(error as Error).message}`)
  }
  if (pending.length > 0) flushTimer = setTimeout(() => void flush(), BATCH_MS)
}

async function cursorNow(): Promise<number> {
  return new Promise(ok => execFile(chief, ['cursor'], (e, out) => ok(e ? 0 : Number(out.trim()) || 0)))
}

async function follow(conversation: string) {
  if (followFor === conversation && follower) return
  follower?.kill()
  followFor = conversation
  const after = await cursorNow()
  // 主会话从 Claude 换到这边：接手（--take-over），之前在听的那个会自己退出。
  const p = spawn(chief, ['events', '--after', String(after), '--follow', '--take-over'], { stdio: ['ignore', 'pipe', 'pipe'] })
  follower = p
  log(`替主会话 ${conversation} 听新消息（从 ${after} 之后）`)
  let buf = ''
  p.stdout.on('data', d => {
    buf += String(d)
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const l of lines.filter(x => x.trim())) {
      if (/"chief":\s*"(stopped|handed_over)"/.test(l)) {
        // 你叫停了，或者别的会话（比如 Claude App 里）接手了：让出来，等这边再有会话跑 chief hub open。
        log(`让出主会话：${l}`)
        yieldedAt = hubAt
        writeFileSync(yieldFile, JSON.stringify({ at: yieldedAt }), { mode: 0o600 })
        continue
      }
      pending.push(l)
    }
    if (pending.length > 0 && !flushTimer) flushTimer = setTimeout(() => void flush(), BATCH_MS)
  })
  p.on('close', () => {
    if (follower === p) {
      follower = null
      followFor = null
    }
  })
}

// ── 核对「你说了发」：读主会话的记录，你敲的话交给面板的 prompt.submit，主会话跑 ask-confirm 交给 tool.call。

const seen = new Map<string, number>()

function userText(content: string): string {
  const m = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)
  return (m ? m[1]! : content).trim()
}

async function watchHub(rt: Awaited<ReturnType<typeof createRuntime>>, conversation: string) {
  const steps = tailSteps(transcriptOf(conversation, true), 512 * 1024)
  const last = seen.get(conversation)
  const fresh = last === undefined ? [] : steps.filter(s => (s.step_index ?? -1) > last)
  seen.set(conversation, Math.max(last ?? -1, ...steps.map(s => s.step_index ?? -1)))
  for (const s of fresh) {
    if (s.source === 'USER_EXPLICIT' && s.type === 'USER_INPUT' && s.content) {
      await rt.emit('prompt.submit', { text: userText(s.content), origin: { kind: 'composer' } })
    }
    for (const c of commandsOf(s)) {
      // 记录里先有命令、命令才跑：过几秒再核对，等 ask-confirm 把请求写好。
      if (c.includes('ask-confirm')) for (const ms of [2_000, 6_000, 15_000]) setTimeout(() => void rt.emit('tool.call', { tool: 'Bash', command: c }), ms)
    }
  }
}

// ── 办会话请求（chief session start / send）。

let requestsAt = 0

function newRequests(): string[] {
  const file = files.sessionRequests
  if (!existsSync(file)) return []
  const size = statSync(file).size
  if (size < requestsAt) requestsAt = 0
  if (size === requestsAt) return []
  const fd = openSync(file, 'r')
  const buf = Buffer.alloc(size - requestsAt)
  try {
    readSync(fd, buf, 0, buf.length, requestsAt)
  } finally {
    closeSync(fd)
  }
  const text = buf.toString('utf8')
  const end = text.lastIndexOf('\n') + 1
  requestsAt += Buffer.byteLength(text.slice(0, end))
  return text.slice(0, end).split('\n').filter(l => l.trim())
}

async function handle(line: string) {
  let r: { id?: string; at?: string; op?: string; to?: string; title?: string; text?: string }
  try {
    r = JSON.parse(line)
  } catch {
    return
  }
  if (typeof r.id !== 'string' || !/^[0-9a-f]{16}$/.test(r.id) || typeof r.text !== 'string') return
  // 放了两分钟还没办的（sidecar 没在跑时攒下的）不补办：发请求的命令早就报超时了。
  if (!r.at || Date.now() - Date.parse(r.at) > 120_000) return
  let result: Record<string, unknown>
  try {
    if (r.op === 'start') result = { ok: true, session: await startConversation(r.text, r.title) }
    else if (r.op === 'send') {
      const to = r.to === 'hub' ? hub : r.to
      if (!to || !AG_SESSION.test(to)) throw new Error(r.to === 'hub' ? '还没认出主会话（主会话开张时要跑 chief hub open）' : '会话编号不对')
      await sendTo(to, r.text)
      result = { ok: true }
    } else throw new Error('不认识的请求')
  } catch (error) {
    result = { ok: false, error: (error as Error).message.slice(0, 300) }
  }
  mkdirSync(files.sessionResults, { recursive: true, mode: 0o700 })
  writeFileSync(join(files.sessionResults, `${r.id}.json`), JSON.stringify(result), { mode: 0o600 })
}

// ── 起来。

const rt = createRuntime({
  name: 'antigravity',
  pluginRoot: resolve(here, '../..'),
  storePath: join(dataDir, 'store.json'),
  cwd: join(homedir(), 'chief'),
  // 面板发给主会话的话。还没有主会话（或者主会话让出去了）时点「开消息中心」：在 chief 项目里开一个新会话当主会话。
  submit: async text => {
    if (text.trim() === '开 chief 消息中心' && (!hub || hubAt <= yieldedAt)) {
      await startConversation(text, 'chief 消息中心')
      return
    }
    if (!hub) throw new Error('还没有主会话：到设置页点「开消息中心」')
    await sendTo(hub, text)
  },
})
const { register } = await import('../../hooks/register.tsx')
await rt.load(register)
await rt.emit('session.start', {})

const token = env.ANTIGRAVITY_SIDECAR_UI_TOKEN ?? randomBytes(24).toString('hex')
const port = Number(env.ANTIGRAVITY_SIDECAR_WEB_PORT ?? 0)
const server = await serve(rt, { port, token, title: 'chief' })
const addr = server.address()
log(`面板在 127.0.0.1:${typeof addr === 'object' && addr ? addr.port : '?'}`)
if (!env.ANTIGRAVITY_SIDECAR_UI_TOKEN) log(`单独打开：http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : '?'}/?token=${token}`)

if (existsSync(files.sessionRequests)) requestsAt = statSync(files.sessionRequests).size
setInterval(() => {
  for (const l of newRequests()) void handle(l)
}, REQUEST_MS)

const tick = async () => {
  const found = findHub()
  if (found && (found.d !== hub || found.at !== hubAt)) {
    if (found.d !== hub) seen.delete(found.d)
    hub = found.d
    hubAt = found.at
    log(`主会话是 ${hub}（${hubAt} 开张）`)
  }
  if (!hub) return
  await watchHub(rt, hub)
  if (hubAt > yieldedAt) await follow(hub)
  else if (follower) {
    follower.kill()
    follower = null
    followFor = null
  }
}
await tick()
setInterval(() => void tick().catch(e => log(`看主会话没成：${(e as Error).message}`)), SCAN_MS)
