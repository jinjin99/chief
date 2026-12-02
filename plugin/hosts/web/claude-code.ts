// 网页版运行时里的 'claude-code'：面板代码 import 的 atom / read / update，和 JSX 编译到的 h / Fragment。
// 面板（plugin/hooks）不用改：tsconfig 把 'claude-code' 指到这里，类型只在编译时用，运行时只有下面这几个值。
import type { Node } from './tree'

export type AtomRef<T> = { id: string; initial: T }

type Host = { ui: { invalidate: (what?: string) => void } }

const values = new Map<string, unknown>()

export function atom<T>(ref: { plugin: string; key: string }, initial: T): AtomRef<T> {
  return { id: `${ref.plugin}:${ref.key}`, initial }
}

export async function read<T>(_: unknown, a: AtomRef<T>): Promise<T> {
  return (values.has(a.id) ? values.get(a.id) : a.initial) as T
}

// 写了就重画（和 Claude Code 一样：读这个值的画面跟着变）。
export async function update<T>($: Host, a: AtomRef<T>, fn: (v: T) => T): Promise<void> {
  values.set(a.id, fn(await read($, a)))
  $.ui.invalidate('ui.render')
}

export const Fragment = Symbol('Fragment')

export function h(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Node {
  if (typeof type === 'function') return (type as (p: unknown) => Node)({ ...props, children })
  return { type: type as string | symbol, props: props ?? {}, children: children.flat(Infinity) as Node[] }
}

// tsx 只对本目录用 tsconfig 里的 jsxFactory，面板目录里的 TSX 编译成 React.createElement：两种都接上。
Object.assign(globalThis, { h, Fragment, React: { createElement: h, Fragment } })
