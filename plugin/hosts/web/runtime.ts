// 网页版运行时：在 Node 里实现面板用到的那部分 Claude Code 插件接口（$），让 plugin/hooks 原样跑，画出来的树翻成 HTML。
// 和应用有关的只有 Host 这几样：主会话怎么收面板发的话、插件存储放哪、会话开在哪。Antigravity 的 sidecar、单独开网页都用它。
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { ELEMENTS, render, type Handlers, type Node } from './tree'

export interface Host {
  // 应用名（antigravity、web）：确认钥匙按它分开记（chief key set --host）。
  name: string
  // 插件目录（plugin/），面板读版本号用。
  pluginRoot: string
  // 插件存储（确认钥匙在里面）：只有这个进程读写，权限 600。
  storePath: string
  // 面板发给主会话的话（「chief：…」）。
  submit: (text: string) => Promise<void>
  // 主会话的工作目录（设置页「在这里开消息中心」用）。
  cwd: string
}

type Hook = ($: unknown, e: Record<string, unknown>, next: (e: Record<string, unknown>) => Promise<unknown>) => unknown
type Register = (on: (event: string, a: unknown, b?: unknown) => void) => void

const PANE = { component: 'Pane', requestId: 'chief' }
const TOAST_MS = 8_000

export interface Runtime {
  $: Record<string, unknown>
  load: (register: Register) => Promise<void>
  emit: (event: string, e: Record<string, unknown>) => Promise<unknown>
  view: () => Promise<{ html: string; rev: number; toasts: string[] }>
  act: (id: string, value: string) => Promise<boolean>
  onChange: (fn: () => void) => () => void
}

function run(argv: string[], opts: { stdin?: string; cwd?: string; timeoutMs?: number } = {}) {
  return new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve, reject) => {
    const [cmd, ...args] = argv
    if (cmd === undefined) return reject(new Error('empty argv'))
    const p = spawn(cmd, args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = opts.timeoutMs ? setTimeout(() => p.kill(), opts.timeoutMs) : null
    p.stdout.on('data', d => { stdout += d })
    p.stderr.on('data', d => { stderr += d })
    p.on('error', reject)
    p.on('close', code => {
      if (timer) clearTimeout(timer)
      resolve({ exitCode: code ?? 1, stdout, stderr })
    })
    p.stdin.end(opts.stdin ?? '')
  })
}

async function* follow(argv: string[]): AsyncGenerator<{ stream: 'stdout' | 'stderr'; text: string }> {
  const [cmd, ...args] = argv
  if (cmd === undefined) return
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const queue: { stream: 'stdout' | 'stderr'; text: string }[] = []
  let done = false
  let wake: (() => void) | null = null
  const push = (stream: 'stdout' | 'stderr') => (d: Buffer) => { queue.push({ stream, text: String(d) }); wake?.() }
  p.stdout.on('data', push('stdout'))
  p.stderr.on('data', push('stderr'))
  p.on('close', () => { done = true; wake?.() })
  p.on('error', () => { done = true; wake?.() })
  while (true) {
    const next = queue.shift()
    if (next) yield next
    else if (done) return
    else await new Promise<void>(r => { wake = r })
  }
}

function store(path: string) {
  const load = (): Record<string, unknown> => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  return {
    get: async (k: string) => load()[k] ?? null,
    set: async (k: string, v: unknown) => {
      const all = load()
      all[k] = v
      if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      writeFileSync(path, JSON.stringify(all), { mode: 0o600 })
      chmodSync(path, 0o600)
    },
  }
}

const matches = (m: unknown, e: Record<string, unknown>) =>
  m === undefined || (typeof m === 'object' && m !== null && Object.entries(m).every(([k, v]) => e[k] === v))

export function createRuntime(host: Host): Runtime {
  Object.assign(globalThis, { chiefHost: host.name })
  const hooks = new Map<string, { matcher: unknown; fn: Hook }[]>()
  const toasts: { at: number; text: string }[] = []
  const listeners = new Set<() => void>()
  let rev = 0
  let handlers: Handlers = new Map()
  let pending: NodeJS.Timeout | null = null

  const changed = () => {
    if (pending) return
    // 一下子改好几个值只重画一次。
    pending = setTimeout(() => {
      pending = null
      rev++
      for (const fn of listeners) fn()
    }, 30)
  }

  const $: Record<string, unknown> = {
    plugin: { root: host.pluginRoot },
    process: { run, spawn: ({ argv }: { argv: string[] }) => follow(argv) },
    fs: { read: (p: string) => readFile(p, 'utf8'), write: (p: string, s: string) => writeFile(p, s) },
    store: store(host.storePath),
    clock: {
      every: (ms: number, fn: () => unknown) => {
        const t = setInterval(() => { void Promise.resolve().then(fn).catch(() => {}) }, ms)
        return { cancel: () => clearInterval(t) }
      },
    },
    ui: {
      resolve: () => Object.fromEntries(ELEMENTS.map(k => [k, k])),
      open: async () => ({ isPlaced: true }),
      invalidate: () => changed(),
      toast: async (text: string) => { toasts.push({ at: Date.now(), text: String(text) }); changed() },
    },
    prompt: { submit: ({ text }: { text: string }) => host.submit(text) },
    session: {
      cwd: async () => host.cwd,
      usage: async () => { throw new Error('not available') },
    },
    model: { complete: async () => { throw new Error('not available') } },
    command: { register: async () => {} },
  }

  const emit = async (event: string, e: Record<string, unknown>): Promise<unknown> => {
    const list = (hooks.get(event) ?? []).filter(h => matches(h.matcher, e))
    const step = async (i: number, ev: Record<string, unknown>): Promise<unknown> =>
      i >= list.length ? undefined : list[i]!.fn($, ev, x => step(i + 1, x))
    return step(0, e)
  }

  return {
    $,
    async load(register) {
      register((event, a, b) => {
        const fn = (typeof a === 'function' ? a : b) as Hook
        const matcher = typeof a === 'function' ? undefined : a
        hooks.set(event, [...(hooks.get(event) ?? []), { matcher, fn }])
      })
    },
    emit,
    async view() {
      const tree = (await emit('ui.render', { ...PANE, surface: 'desktop' })) as Node
      const next: Handlers = new Map()
      const html = render(tree, next)
      handlers = next
      const now = Date.now()
      while (toasts.length > 0 && now - toasts[0]!.at > TOAST_MS) toasts.shift()
      return { html, rev, toasts: toasts.map(t => t.text) }
    },
    async act(id, value) {
      const fn = handlers.get(id)
      if (!fn) return false
      try {
        await fn(value)
      } catch (error) {
        toasts.push({ at: Date.now(), text: error instanceof Error ? error.message : String(error) })
      }
      changed()
      return true
    },
    onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
