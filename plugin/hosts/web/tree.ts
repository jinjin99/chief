// 面板画出来的一棵树（JSX 编译成 h(...) 的结果），和把它翻成 HTML。
// 只认面板用到的几种元素：Box、Text、Button、Input、Select、Markdown、Code、Svg。字都转义；链接只认 http(s)；SVG 当图片放（里面的脚本不跑）。

export type Node = string | number | boolean | null | undefined | { type: string | symbol; props: Record<string, unknown>; children: Node[] } | Node[]

export const ELEMENTS = ['Box', 'Text', 'Button', 'Input', 'Select', 'Markdown', 'Code', 'Svg'] as const

// 按钮、输入框、下拉框的回调：画一次记一次，网页上点了按地址找回来。
export type Handlers = Map<string, (value: string) => unknown>

const SPACE: Record<string, number> = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 }
const SIZE: Record<string, string> = { caption: '11px', footnote: '12px', body: '13px', heading: '15px', title: '18px' }

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const space = (v: unknown) => (typeof v === 'number' ? `${v * 8}px` : typeof v === 'string' ? (SPACE[v] !== undefined ? `${SPACE[v]}px` : '') : '')
const len = (v: unknown) => (typeof v === 'number' ? (v === 0 ? '0' : `${v * 8}px`) : typeof v === 'string' && /^\d+(\.\d+)?(%|px)?$/.test(v) ? (/\d$/.test(v) ? `${v}px` : v) : '')
const color = (v: unknown) => (typeof v === 'string' && /^[a-zA-Z]+$/.test(v) ? `var(--c-${v.toLowerCase()}, currentColor)` : '')
const flexWord = (v: unknown) => (typeof v === 'string' && /^[a-z-]+$/.test(v) ? v : '')

function style(rules: Record<string, string>): string {
  const s = Object.entries(rules).filter(([, v]) => v !== '').map(([k, v]) => `${k}:${v}`).join(';')
  return s === '' ? '' : ` style="${esc(s)}"`
}

function boxStyle(p: Record<string, unknown>): string {
  const border = p.borderStyle !== undefined && p.borderStyle !== 'none'
  return style({
    'flex-direction': p.flexDirection === 'column' ? 'column' : 'row',
    gap: space(p.gap),
    'align-items': flexWord(p.alignItems),
    'justify-content': flexWord(p.justifyContent),
    'flex-wrap': p.flexWrap === 'wrap' ? 'wrap' : '',
    'flex-grow': typeof p.flexGrow === 'number' ? String(p.flexGrow) : '',
    'flex-shrink': typeof p.flexShrink === 'number' ? String(p.flexShrink) : '',
    width: len(p.width),
    'min-width': len(p.minWidth),
    padding: space(p.padding),
    'padding-left': space(p.paddingX ?? p.paddingLeft),
    'padding-right': space(p.paddingX),
    'padding-top': space(p.paddingY),
    'padding-bottom': space(p.paddingY),
    'margin-top': space(p.marginTop),
    'margin-bottom': space(p.marginBottom),
    border: border ? `1px solid ${color(p.borderColor) || 'var(--c-inactive)'}` : '',
    'border-radius': border ? '8px' : '',
  })
}

function textStyle(p: Record<string, unknown>): string {
  return style({
    'font-size': typeof p.size === 'string' ? (SIZE[p.size] ?? '') : '',
    color: color(p.color),
    'font-weight': p.weight === 'semibold' ? '600' : p.weight === 'bold' ? '700' : '',
    opacity: p.dimColor ? '0.62' : '',
  })
}

// Markdown：只做加粗、行内代码、链接、换行，其余照原文显示。
export function markdown(src: string): string {
  return src.split('\n').map(line => {
    let out = ''
    const re = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*/g
    let last = 0
    for (const m of line.matchAll(re)) {
      out += esc(line.slice(last, m.index))
      if (m[1] !== undefined) out += `<a href="${esc(m[2]!)}" target="_blank" rel="noopener noreferrer">${esc(m[1])}</a>`
      else if (m[3] !== undefined) out += `<code>${esc(m[3])}</code>`
      else out += `<b>${esc(m[4]!)}</b>`
      last = m.index + m[0].length
    }
    return out + esc(line.slice(last))
  }).join('<br>')
}

// 一个控件的地址：有 key 用 key，没有用文字；同一次画里重了就加序号。画面重画后地址不变，点旧画面上的按钮也找得到。
function address(kind: string, p: Record<string, unknown>, children: Node[], used: Map<string, number>): string {
  const base = `${kind}:${typeof p.key === 'string' ? p.key : typeof p.label === 'string' ? p.label : plain(children)}`
  const n = used.get(base) ?? 0
  used.set(base, n + 1)
  return n === 0 ? base : `${base}#${n}`
}

export function plain(n: Node): string {
  if (n === null || n === undefined || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(plain).join('')
  return n.children.map(plain).join('')
}

export function render(root: Node, handlers: Handlers): string {
  const used = new Map<string, number>()
  const walk = (n: Node, inline: boolean): string => {
    if (n === null || n === undefined || typeof n === 'boolean') return ''
    if (typeof n === 'string' || typeof n === 'number') return esc(String(n))
    if (Array.isArray(n)) return n.map(c => walk(c, inline)).join('')
    const p = n.props
    const kids = (inl: boolean) => n.children.map(c => walk(c, inl)).join('')
    if (typeof n.type === 'symbol') return kids(inline)
    switch (n.type) {
      case 'Box':
        return `<div class="box"${boxStyle(p)}>${kids(false)}</div>`
      case 'Text': {
        const wrap = p.wrap === 'truncate-end' || p.wrap === 'truncate' ? ' trunc' : ''
        return `<span class="text${inline ? '' : ' blk'}${wrap}"${textStyle(p)}>${kids(true)}</span>`
      }
      case 'Button': {
        const id = address('b', p, n.children, used)
        if (typeof p.onPress === 'function') handlers.set(id, p.onPress as () => unknown)
        const label = n.children.length > 0 ? kids(true) : esc(String(p.label ?? ''))
        // 里面套着 Text 的（列表里的标题、页签）在 Claude 里是能点的文字，不画成按钮框。
        const rich = n.children.some(c => typeof c === 'object' && c !== null && !Array.isArray(c))
        const cls = p.variant === 'primary' ? 'btn primary' : rich ? 'btn row' : 'btn'
        return `<button class="${cls}" data-a="${esc(id)}"${p.disabled ? ' disabled' : ''}>${label}</button>`
      }
      case 'Input': {
        const id = address('i', p, [], used)
        if (typeof p.onSubmit === 'function') handlers.set(id, p.onSubmit as (v: string) => unknown)
        const rows = typeof p.rows === 'number' && p.rows > 1 ? p.rows : 1
        const val = typeof p.value === 'string' ? p.value : ''
        const ph = typeof p.placeholder === 'string' ? ` placeholder="${esc(p.placeholder)}"` : ''
        const field = rows > 1 ? `<textarea name="v" rows="${rows}"${ph}>${esc(val)}</textarea>` : `<input name="v" value="${esc(val)}"${ph}>`
        const label = typeof p.label === 'string' ? `<span class="text">${esc(p.label)}</span>` : ''
        return `<form class="input" data-a="${esc(id)}">${label}${field}<button class="btn" type="submit">${esc(String(p.submitLabel ?? 'OK'))}</button></form>`
      }
      case 'Select': {
        const id = address('s', p, [], used)
        if (typeof p.onSelect === 'function') handlers.set(id, p.onSelect as (v: string) => unknown)
        const opts = (Array.isArray(p.options) ? p.options : []) as { value: string; label: string }[]
        return `<select data-a="${esc(id)}">${opts.map(o => `<option value="${esc(String(o.value))}"${o.value === p.value ? ' selected' : ''}>${esc(String(o.label))}</option>`).join('')}</select>`
      }
      case 'Markdown':
        return `<div class="md${p.dimColor ? ' dim' : ''}">${markdown(String(p.text ?? ''))}</div>`
      case 'Code':
        return `<pre class="code"><code>${esc(String(p.source ?? ''))}</code></pre>`
      case 'Svg':
        return `<img class="svg" alt="${esc(String(p.alt ?? ''))}" src="data:image/svg+xml;base64,${Buffer.from(String(p.source ?? '')).toString('base64')}">`
      default:
        return kids(inline)
    }
  }
  return walk(root, false)
}
