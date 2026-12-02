// 面板跑在哪个应用里：Claude Code 里是 claude；别的应用里由网页版运行时（plugin/hosts/web）设 globalThis.chiefHost（antigravity、web）。
// 只在 Claude 里成立的（分诊走 Claude 订阅、主会话的额度、App 的会话工具）在别处不显示，提示文字换成那个应用里的说法（见 i18n.ts 的 AWAY）。
export function hostName(): string {
  const h = (globalThis as { chiefHost?: unknown }).chiefHost
  return typeof h === 'string' && h !== '' ? h : 'claude'
}

export function onClaude(): boolean {
  return hostName() === 'claude'
}
