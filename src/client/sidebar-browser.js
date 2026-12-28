import { sidebarPage } from './sidebar-page.js'

// 只从 DSH 正在展示的会话取目标。其他会话及非活动标签可能仍在 DOM 中保活。
export function sidebarTarget(sidebar, sessionId, switchTo) {
  if (sidebar.mounted.getSnapshot() !== sessionId) return { error: '请在当前会话打开右侧浏览器。' }
  const visible = node => node && !node.closest('[hidden],[aria-hidden="true"]') &&
    node.checkVisibility({ visibilityProperty: true }) && node.getBoundingClientRect().width > 0
  const belongs = node => node.closest('[data-sidebar-right-session]')?.dataset.sidebarRightSession === sessionId
  const tabs = sidebar.openTabs.getSnapshot().filter(tab => tab.sessionId === sessionId && tab.kind === 'browser')
  const buttons = [...document.querySelectorAll('[data-dockkit-tab]')].filter(belongs)
  const frames = [...document.querySelectorAll('[data-sidebar-browser-frame]')].filter(belongs)
  const tabOf = frame => frame.closest('[data-sidebar-right-tab]')?.dataset.sidebarRightTab
  const active = frames.filter(frame => visible(frame) && tabs.some(t => t.tabId === tabOf(frame)))
  const list = tabs.map(({ tabId }) => {
    const button = buttons.find(b => b.dataset.dockkitTab === tabId)
    return { tabId, title: button?.innerText.trim().slice(0, 180), visible: active.some(f => tabOf(f) === tabId) }
  })
  if (switchTo) {
    const button = buttons.find(b => b.dataset.dockkitTab === switchTo)
    if (!tabs.some(t => t.tabId === switchTo) || !visible(button)) return { error: '该浏览器标签不在当前会话。' }
    button.click()
    return { switched: switchTo }
  }
  if (active.length !== 1) return { tabs: list, error: active.length
    ? '右侧同时展示多个页面，请只保留一个可见网页。' : '右侧没有可见的网页，请在当前会话打开浏览器。' }
  return { tabs: list, tabId: tabOf(active[0]), frame: active[0] }
}

const stale = '会话、网页或控件已变化，请重新读取当前页面。'

// Only fixed actions cross the authenticated ChatChat channel. Build the page
// function here, never execute a script supplied by the host or model.
export function createSidebarReader(sidebar) {
  let snapshot
  return async ({ sessionId, action, ref, text, delta, offset = 0, tabId, key }) => {
    const prior = snapshot
    snapshot = undefined
    const target = sidebarTarget(sidebar, sessionId, action === 'switch' ? tabId : undefined)
    if (target.error || target.switched) return target
    const { frame } = target
    if (frame.tagName !== 'WEBVIEW' || !frame.executeJavaScript) return { error: '当前页面需要桌面版的内置浏览器。' }
    if (!/^https?:\/\//i.test(frame.getURL())) return { error: '请先等待网页加载完成。' }
    const guest = frame.getWebContentsId()
    let control
    if (action !== 'read') {
      if (!prior || prior.sessionId !== sessionId || prior.key !== key || prior.frame !== frame ||
          prior.guest !== guest || prior.tabId !== target.tabId) return { error: stale }
      control = prior.controls.find(c => c.ref === ref)
      if (action !== 'scroll' && !control) return { error: stale }
    }
    const args = { action, control, text, delta, offset, stamp: action === 'read' ? undefined : prior.revision }
    const result = await frame.executeJavaScript('(' + sidebarPage.toString() + ')(' + JSON.stringify(args) + ')')
    if (result.error || (action !== 'read' && action !== 'fill')) return result
    if (sidebarTarget(sidebar, sessionId).frame !== frame || frame.getWebContentsId() !== guest) return { error: stale }
    if (action === 'fill') {
      snapshot = prior
      return result
    }
    const { revision, ...page } = result
    snapshot = { key, sessionId, frame, guest, tabId: target.tabId, revision, controls: page.controls }
    return { tabs: target.tabs, activeTabId: target.tabId, ...page }
  }
}

export function serveSidebar(ctx, source, call) {
  if (!globalThis.window?.dshDesktop?.browser) return
  let stop
  function bind() {
    stop?.()
    const sessionId = source.getSnapshot()?.sessionId
    const sidebar = ctx.get('sidebarRight')
    if (!sessionId || !sidebar?.mounted || !sidebar?.openTabs) return
    const reader = createSidebarReader(sidebar)
    const controller = new AbortController()
    const { signal } = controller
    stop = () => controller.abort()
    const answer = async request => {
      let value
      try { value = await reader(request) }
      catch { value = { error: '右侧网页无法读取，请检查当前页面或重新加载。' } }
      if (!signal.aborted) await call('sidebar-result', { id: request.id, value }, signal)
    }
    const loop = async () => {
      while (!signal.aborted) {
        try {
          const request = await call('sidebar-wait', { sessionId }, signal)
          if (signal.aborted) return
          if (request?.sessionId === sessionId) void answer(request).catch(() => {})
          else if (request?.unavailable) await new Promise(resolve => setTimeout(resolve, 2500))
        } catch {
          if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 1500))
        }
      }
    }
    void loop()
  }
  const unsubscribe = source.subscribe(bind)
  bind()
  return () => { unsubscribe(); stop?.() }
}
