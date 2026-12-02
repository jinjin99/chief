// 面板的网页：只听本机（127.0.0.1），每个请求都要带令牌（网址里的 ?token=，或请求头 X-Sidecar-Token，和 Antigravity 的 sidecar 一样）。
// GET /        页面
// GET /view    现在画出来的 HTML
// GET /stream  画面变了就推一行（Server-Sent Events），页面再来拿
// POST /act    点了按钮、提交了输入框、选了下拉框：{ id, value }
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'

import type { Runtime } from './runtime'

const MAX_BODY = 64 * 1024

function sameToken(given: string | null | undefined, want: string): boolean {
  if (typeof given !== 'string' || given.length !== want.length) return false
  return timingSafeEqual(Buffer.from(given), Buffer.from(want))
}

function body(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let s = ''
    req.on('data', d => {
      s += d
      if (s.length > MAX_BODY) reject(new Error('too large'))
    })
    req.on('end', () => resolve(s))
    req.on('error', reject)
  })
}

export function serve(rt: Runtime, opts: { port: number; token: string; title: string }): Promise<Server> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const given = req.headers['x-sidecar-token'] ?? url.searchParams.get('token')
    if (!sameToken(Array.isArray(given) ? given[0] : given, opts.token)) {
      res.writeHead(401).end('unauthorized')
      return
    }
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors *",
    }
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(page(opts.title))
      } else if (req.method === 'GET' && url.pathname === '/view') {
        res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify(await rt.view()))
      } else if (req.method === 'GET' && url.pathname === '/stream') {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' })
        res.write(': hi\n\n')
        const off = rt.onChange(() => res.write('data: changed\n\n'))
        const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
        req.on('close', () => { off(); clearInterval(ping) })
      } else if (req.method === 'POST' && url.pathname === '/act') {
        const data = JSON.parse(await body(req)) as { id?: unknown; value?: unknown }
        if (typeof data.id !== 'string' || data.id.length > 300) {
          res.writeHead(400).end('bad request')
          return
        }
        const ok = await rt.act(data.id, typeof data.value === 'string' ? data.value.slice(0, 20_000) : '')
        res.writeHead(ok ? 200 : 409, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify({ ok }))
      } else {
        res.writeHead(404).end('not found')
      }
    } catch {
      if (!res.headersSent) res.writeHead(500).end('error')
    }
  })
  return new Promise(resolve => server.listen(opts.port, '127.0.0.1', () => resolve(server)))
}

// 页面：拿 /view 画上去，/stream 一说变了就再拿。重画时保住正在输入的字和光标。
function page(title: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title.replace(/[<>&"]/g, '')}</title>
<style>
:root{--bg:#ffffff;--fg:#1f2328;--c-inactive:#d0d4da;--c-error:#cf222e;--c-warning:#9a6700;--c-success:#1a7f37;--c-claude:#c15f3c;--c-suggestion:#0969da;--btn:#f3f4f6;--btn-fg:#1f2328;--accent:#c15f3c}
@media (prefers-color-scheme: dark){:root{--bg:#16181c;--fg:#e6e8eb;--c-inactive:#3a3f47;--c-error:#ff7b72;--c-warning:#e3b341;--c-success:#56d364;--c-claude:#e08a68;--c-suggestion:#58a6ff;--btn:#262a31;--btn-fg:#e6e8eb;--accent:#e08a68}}
html,body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}
#root{padding:4px 8px 24px}
.box{display:flex;min-width:0}
.text{white-space:pre-wrap;overflow-wrap:anywhere}
.text.blk{display:block;min-width:0}
.text.trunc{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btn{font:inherit;font-size:12px;line-height:18px;padding:1px 8px;border:1px solid var(--c-inactive);border-radius:6px;background:transparent;color:inherit;cursor:pointer;text-align:left;max-width:100%}
.btn:hover{background:var(--btn)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.primary:hover{filter:brightness(1.08)}
.btn.row{border:none;background:none;padding:0;font-size:inherit;line-height:inherit;border-radius:0}
.btn.row:hover{background:none;opacity:.8}
.btn:disabled{opacity:.5;cursor:default}
.input{display:flex;gap:6px;align-items:flex-start;width:100%}
.input input,.input textarea{flex:1;min-width:0;font:inherit;padding:3px 6px;border:1px solid var(--c-inactive);border-radius:6px;background:transparent;color:inherit}
select{font:inherit;padding:2px 4px;border:1px solid var(--c-inactive);border-radius:6px;background:var(--btn);color:inherit}
.md a{color:var(--c-suggestion)} .md.dim{opacity:.62} code{font-family:ui-monospace,Menlo,monospace;font-size:12px}
pre.code{margin:0;padding:8px;border:1px solid var(--c-inactive);border-radius:6px;overflow:auto;max-height:320px;white-space:pre-wrap}
img.svg{max-width:100%}
#toasts{position:fixed;left:8px;right:8px;bottom:8px;display:flex;flex-direction:column;gap:4px}
#toasts div{background:var(--fg);color:var(--bg);padding:6px 10px;border-radius:6px;font-size:12px}
</style></head>
<body><div id="root"></div><div id="toasts"></div>
<script>
const token = new URLSearchParams(location.search).get('token') || '';
const q = p => p + (p.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
const root = document.getElementById('root');
let busy = false, again = false;
async function load() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    const r = await fetch(q('/view'));
    if (r.ok) paint(await r.json());
  } finally { busy = false; if (again) { again = false; load(); } }
}
function paint(v) {
  const kept = {};
  for (const f of root.querySelectorAll('form[data-a]')) { const el = f.elements.v; if (el && el.value !== el.defaultValue) kept[f.dataset.a] = el.value; }
  const a = document.activeElement, focus = a && a.form && a.form.dataset.a, sel = focus ? [a.selectionStart, a.selectionEnd] : null;
  root.innerHTML = v.html;
  for (const f of root.querySelectorAll('form[data-a]')) { if (f.dataset.a in kept) f.elements.v.value = kept[f.dataset.a]; }
  if (focus) { const f = root.querySelector('form[data-a="' + CSS.escape(focus) + '"]'); if (f) { f.elements.v.focus(); try { f.elements.v.setSelectionRange(sel[0], sel[1]); } catch {} } }
  const t = document.getElementById('toasts'); t.replaceChildren(...v.toasts.map(s => { const d = document.createElement('div'); d.textContent = s; return d; }));
}
async function act(id, value) {
  await fetch('/act', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token }, body: JSON.stringify({ id, value }) });
  load();
}
root.addEventListener('click', e => { const b = e.target.closest('button[data-a]'); if (b) { e.preventDefault(); act(b.dataset.a, ''); } });
root.addEventListener('submit', e => { const f = e.target.closest('form[data-a]'); if (f) { e.preventDefault(); const v = f.elements.v.value; f.elements.v.value = ''; act(f.dataset.a, v); } });
root.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && e.target.tagName === 'TEXTAREA') { e.preventDefault(); e.target.form.requestSubmit(); } });
root.addEventListener('change', e => { const s = e.target.closest('select[data-a]'); if (s) act(s.dataset.a, s.value); });
window.addEventListener('message', e => { if (e.data && e.data.type === 'theme-change') for (const [k, v] of Object.entries(e.data.payload.cssVariables || {})) document.documentElement.style.setProperty(k, v); });
const es = new EventSource(q('/stream')); es.onmessage = () => load();
load(); setInterval(load, 1000);
</script></body></html>`
}
