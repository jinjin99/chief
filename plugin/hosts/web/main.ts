// 单独开面板的网页（不在哪个应用里）：node --import tsx plugin/hosts/web/main.ts，打印带令牌的网址。
// 面板发给主会话的话这里没处送，只打印出来；Antigravity 里用 hosts/antigravity 的 sidecar。
import { randomBytes } from 'node:crypto'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import './claude-code'
import { createRuntime } from './runtime'
import { serve } from './server'

// 面板 import 的 'claude-code' 指到这里的实现（import 和 require 都走这个钩子）。
const shim = new URL('./claude-code.ts', import.meta.url).href
registerHooks({ resolve: (spec, ctx, next) => (spec === 'claude-code' ? { url: shim, shortCircuit: true } : next(spec, ctx)) })

const pluginRoot = resolve(import.meta.dirname, '../..')
const rt = createRuntime({
  name: 'web',
  pluginRoot,
  storePath: process.env.CHIEF_WEB_STORE ?? join(homedir(), '.chief-web', 'store.json'),
  cwd: process.cwd(),
  submit: async text => { console.log(`[给主会话] ${text}`) },
})
const { register } = await import('../../hooks/register.tsx')
await rt.load(register)
await rt.emit('session.start', {})
const token = randomBytes(24).toString('hex')
const server = await serve(rt, { port: Number(process.env.PORT ?? 0), token, title: 'chief' })
const addr = server.address()
console.log(`http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : '?'}/?token=${token}`)
