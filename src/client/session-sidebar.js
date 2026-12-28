import { createSource } from './sources.js'

// 嵌入页独立呈现聊天，工作栏仍交给 DSH 按真实会话保存页签。
export function createBotSidebarSession(ctx) {
  const source = createSource(null)
  ctx.provide('sidebarSessionPanel', source)
  return {
    source,
    bind(sessionId) {
      let binding = sessionId ? { panelId: 'seal-dot', sessionId } : null
      source.set(binding)
      // Cold start can mount the Office session after ChatChat's first selection.
      const frame = binding && globalThis.requestAnimationFrame?.(() => {
        if (source.getSnapshot() !== binding || ctx.layout?.panelInfo?.getSnapshot().activePanelId !== binding.panelId) return
        const sidebar = ctx.get('sidebarRight')
        if (sidebar?.mounted && sidebar.mounted.getSnapshot() !== sessionId) {
          binding = { ...binding }
          source.set(binding)
        }
      })
      return () => {
        if (frame != null) globalThis.cancelAnimationFrame(frame)
        if (source.getSnapshot() === binding) source.set(null)
      }
    },
    toggle() {
      const sidebar = ctx.get('sidebarRight')
      if (!sidebar) throw new Error('右侧工作栏尚未加载，请稍后重试。')
      sidebar.toggleExpanded()
    },
  }
}
