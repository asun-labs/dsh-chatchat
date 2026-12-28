// 在目标文档内运行的独立函数。参数仅含经校验的动作和数据，页面返回值始终是不可信资料。
export function sidebarPage({ action, control, text, delta, offset, stamp }) {
  if (document.documentURI.startsWith('chrome-error:')) return { error: '右侧浏览器加载失败，请检查网址、网络或网站是否允许内嵌。' }
  const url = new URL(location.href)
  if (!['http:', 'https:'].includes(url.protocol)) return { error: '请先加载 HTTP 或 HTTPS 网页。' }
  const revision = [performance.timeOrigin, location.href].join('|')
  if (stamp && revision !== stamp) return { error: '页面已经变化，请重新读取。' }
  const items = document.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"]')
  const describe = (el, i) => {
    if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('[inert],[aria-hidden="true"]')) return
    const box = el.getBoundingClientRect()
    if (!(box.height > 0 && box.width > 0)) return
    const type = el.getAttribute('role') || el.type || el.localName
    if (['password', 'file', 'hidden'].includes(el.type) || /password|one-time-code|cc-/i.test(el.autocomplete || '')) return
    const label = el.getAttribute('aria-label') || el.placeholder || el.title ||
      (['button', 'submit'].includes(el.type) && el.value) || el.innerText || el.id || el.name || ''
    return { ref: i + 1, type, label: label.trim().replace(/\s+/g, ' ').slice(0, 100) }
  }
  if (action === 'scroll') {
    window.scrollBy({ top: delta, behavior: 'instant' })
    return { scrolledTo: window.scrollY }
  }
  if (action === 'click' || action === 'fill') {
    const el = items[control.ref - 1]
    const now = el && describe(el, control.ref - 1)
    if (!now || now.type !== control.type || now.label !== control.label || el.disabled ||
        el.href && !/^https?:$/.test(el.protocol)) return { error: '控件已变化或不可操作，请重新读取。' }
    if (action === 'click') {
      el.click()
      return { clicked: now }
    }
    if (el.readOnly || !['textarea', 'search', 'text', 'url', 'email', 'tel', 'number'].includes(el.type) &&
      !el.isContentEditable) return { error: '请选择可编辑的普通文本框。' }
    el.focus()
    if (el.isContentEditable) el.textContent = text
    else {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text)
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return { filled: now }
  }
  const controls = []
  for (let i = 0; i < items.length && controls.length < 90; i++) {
    const el = items[i]
    const rect = el.getBoundingClientRect()
    if (rect.bottom < 0 || rect.top >= innerHeight) continue
    const detail = describe(el, i)
    if (detail) controls.push(detail)
  }
  const body = document.body?.innerText || ''
  const end = offset + 6000
  url.username = url.password = ''
  for (const key of url.searchParams.keys()) if (/token|secret|password|auth|key|session|code/i.test(key)) url.searchParams.set(key, '***')
  url.hash = ''
  return { revision, title: document.title.slice(0, 300), url: url.href.slice(0, 1500),
    content: body.slice(offset, end), nextOffset: body.length > end ? end : undefined, controls }
}
