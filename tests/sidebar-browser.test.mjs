import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createSidebarChannel, createSidebarTool } from '../src/host/sidebar-browser.js'
import { createSidebarReader, sidebarTarget } from '../src/client/sidebar-browser.js'
import { createBotSidebarSession } from '../src/client/session-sidebar.js'
import { sidebarPage } from '../src/client/sidebar-page.js'
import { modulesFor } from '../index.js'
import * as sidebarBrowser from '../src/host/sidebar-browser.js'

test('standalone and integrated Bot sessions share the same sidebar implementation', () => {
  for (const integrated of [false, true]) assert.ok(modulesFor({ integrated }).includes(sidebarBrowser))
})

test('startup restores the active Bot only, stale unbind does not affect its replacement', t => {
  const frames = new Set()
  globalThis.requestAnimationFrame = fn => { frames.add(fn); return fn }
  globalThis.cancelAnimationFrame = fn => frames.delete(fn)
  t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame })
  let panel = 'seal-dot'
  const session = createBotSidebarSession({
    provide() {}, get: () => ({ mounted: { getSnapshot: () => 'office' } }),
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: panel }) } },
  })
  const release = session.bind('a')
  const first = session.source.getSnapshot()
  for (const fn of frames) fn()
  assert.notEqual(session.source.getSnapshot(), first)
  const next = session.bind('b')
  release()
  panel = 'office'
  const before = session.source.getSnapshot()
  for (const fn of frames) fn()
  assert.equal(session.source.getSnapshot(), before)
  next()
  assert.equal(session.source.getSnapshot(), null)
})

test('no double delivery, stale identity or replay across agent instances', async t => {
  const channel = createSidebarChannel()
  t.after(channel.dispose)
  let epoch = 1
  const identity = { capture() {
    const start = epoch
    return () => { if (epoch !== start) throw Error('account changed') }
  } }
  const tool = createSidebarTool(channel, identity)
  const agent = { session: { id: 'current' } }
  const ask = (args, owner = agent) => tool.execute(args, { agent: owner })
  const request = channel.wait('current', undefined, identity.capture())
  await assert.rejects(ask({}, { id: 'other' }), /桌面/)
  const answer = ask({})
  const action = await request
  await assert.rejects(ask({}), /依次/)
  channel.result(action.id, { title: 'first' })
  channel.result(action.id, { title: 'second' })
  assert.equal(JSON.parse(await answer).title, 'first')
  await assert.rejects(ask({ action: 'click', ref: 1 }, { id: 'current' }), /请先/)
  epoch++
  await assert.rejects(ask({ action: 'click', ref: 1 }), /changed/)
  const abort = new AbortController()
  const poll = channel.wait('current', abort.signal, identity.capture())
  abort.abort()
  assert.equal(await poll, null)
  await assert.rejects(ask({}), /桌面/)
})

test('actual Chromium document read, fill, click, scroll, switch and invalidation', {
  skip: !process.env.SEAL_TEST_CHROMIUM,
}, async t => {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ executablePath: process.env.SEAL_TEST_CHROMIUM })
  t.after(() => browser.close())
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end('<main>正文</main><input type="password" value="secret"><input id="kw"><button onclick="document.querySelector(\'main\').textContent=kw.value">搜索</button><div style="height:1500px"></div>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const page = await browser.newPage()
  await page.setContent(`<div data-sidebar-right-session="current">
    <button data-dockkit-tab="first">测试</button><button data-dockkit-tab="two" onclick="this.textContent='已切换'">第二页</button>
    <div data-sidebar-right-tab="first"><webview style="display:block;width:450px" data-sidebar-browser-frame="webview"><iframe src="http://127.0.0.1:${server.address().port}/?token=redact"></iframe></webview></div></div>`)
  await page.exposeFunction('runInGuest', code => page.frames()[1].evaluate(code))
  await page.evaluate(`window.sidebarPage = (${sidebarPage});window.sidebarTarget = (${sidebarTarget});window.createReader=(${createSidebarReader});window.stale="页面已变化"`)
  await page.evaluate(() => {
    const frame = document.querySelector('webview')
    frame.getWebContentsId = () => 3
    frame.getURL = () => frame.querySelector('iframe').src
    frame.executeJavaScript = window.runInGuest
    window.read = window.createReader({
      mounted: { getSnapshot: () => 'current' },
      openTabs: { getSnapshot: () => ['first','two'].map(tabId => ({ tabId, kind: 'browser', sessionId: 'current' })) },
    })
  })
  const call = args => page.evaluate(a => window.read({ sessionId: 'current', key: '1', action: 'read', ...a }), args)
  assert.match((await call({ sessionId: 'other' })).error, /当前会话/)
  const result = await call({})
  assert.equal(result.activeTabId, 'first')
  assert.deepEqual(result.controls.map(c => c.ref), [2, 3])
  assert.doesNotMatch(JSON.stringify(result), /secret|redact/)
  const text = '搜索词 "); throw 1;//'
  await call({ action: 'fill', ref: 2, text })
  await call({ action: 'click', ref: 3 })
  assert.equal((await call({})).content, text + '\n搜索')
  assert.ok((await call({ action: 'scroll', delta: 100 })).scrolledTo > 0)
  await call({})
  await call({ action: 'scroll', delta: -100 })
  await call({})
  await page.frames()[1].evaluate(() => document.querySelector('button').textContent = '其他')
  assert.match((await call({ action: 'click', ref: 3 })).error, /变化/)
  assert.match((await call({ action: 'switch', tabId: 'unknown' })).error, /当前会话/)
  assert.equal((await call({ action: 'switch', tabId: 'two' })).switched, 'two')
  assert.equal(await page.locator('[data-dockkit-tab="two"]').innerText(), '已切换')
})
