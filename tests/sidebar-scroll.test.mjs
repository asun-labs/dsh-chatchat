import assert from 'node:assert/strict'
import { chromiumLaunchOptions } from './test-environment.mjs'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const { build } = require('esbuild')
const bundle = await build({
  stdin: { contents: "export { TeamSidebar } from './src/client/sidebar.js'; export { SHELL_CSS } from './src/client/styles.js'", resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
  bundle: true, write: false, format: 'cjs', platform: 'node',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  define: { __SEAL_DOT_ICON__: '""', __SEAL_BOT_ROBOT_AVATARS__: '[]' },
})
const module = { exports: {} }
runInNewContext(bundle.outputFiles[0].text, { module, exports: module.exports,
  // This SSR fixture checks DOM ownership; effects and pixel scrolling are covered by the browser smoke.
  require: name => name === '@deepseek-ai/dsh-client-ui-primitives' ? {} : name === 'react' ? { ...React, useLayoutEffect: React.useEffect } : require(name),
})
const { TeamSidebar, SHELL_CSS } = module.exports
const layout = readFileSync(new URL('../src/client/embedded-shell.jsx', import.meta.url), 'utf8').match(/const layout = `([\s\S]*?)`/)[1]

for (const wide of [true, false]) {
  test(`Main Bot stays outside the scrolling list in ${wide ? 'expanded' : 'rail'} mode`, async t => {
    const main = { id: 'main', name: 'Seal Bot', role: 'Coordinator' }
    const bot = { id: 'bot', name: 'Writer', createdAt: 1 }
    const room = { id: 'room', name: 'Group', members: ['main', 'bot'], createdAt: 2 }
    const roster = { ready: true, mainBotId: 'main', bots: [main, bot], rooms: [room], byId: { main, bot }, roomsById: { room }, agentOf: {}, exchangeTurns: {} }
    const sidebarProps = {
      embedded: true, wide,
      SidebarFooter: () => React.createElement('aside', { 'data-library-list': '' }, '知识库'),
      useRoster: pick => pick(roster), useUi: pick => pick({ unread: {} }), useRegistry: pick => pick({}),
      useSessions: pick => pick({ ids: ['office'], byId: { office: { id: 'office', title: 'Office session' } } }),
      useSessionStatus: pick => pick(new Map()), useSessionRetainInfo: (_id, pick) => pick({}), useActivity: pick => pick({}),
      actions: {},
    }
    const html = renderToStaticMarkup(React.createElement(TeamSidebar, sidebarProps))
    const dom = new JSDOM(html)
    try {
      const sidebar = dom.window.document.querySelector('.bt-side')
      const list = sidebar.querySelector('.bt-list')
      const tile = sidebar.querySelector('[data-bot-id="main"]')
      assert.ok(tile)
      assert.equal(list.contains(tile), false, 'scrolling Bot, group and Seal Agent entries must leave the Main Bot fixed')
      assert.ok(list.querySelector('[data-bot-id="bot"]'))
      assert.ok(list.querySelector('[data-room-id="room"]'))
      assert.ok(list.querySelector('.bt-seal-folder'))
      const tabs = [...sidebar.querySelectorAll('[role=tab]')]
      assert.deepEqual(tabs.map(x => x.textContent), wide ? ['Bots', '群聊', 'DSH Agent'] : [])
      if (wide) {
        assert.equal(tabs[0].getAttribute('aria-selected'), 'true')
        assert.equal(list.querySelectorAll('[role=tabpanel]:not([hidden])').length, 1)
        assert.equal(list.nextElementSibling.textContent, '知识库')
      } else assert.equal(sidebar.querySelector('[data-library-list]'), null)
      assert.equal(sidebar.querySelectorAll('[data-bot-id="main"]').length, 1)
    } finally { dom.window.close() }
    if (wide) {
      const { chromium } = require('playwright')
      const browser = await chromium.launch(chromiumLaunchOptions(chromium))
      t.after(() => browser.close())
      const interactive = await browser.newPage()
      const errors = []
      interactive.on('pageerror', error => errors.push(error.message))
      const client = await build({
        stdin: { contents: `
          import React from 'react'
          import {createRoot} from 'react-dom/client'
          import {TeamSidebar} from './src/client/sidebar.js'
          import {installBranding} from './src/client/branding.js'
          installBranding('seal')
          let filter = 'default'
          const listeners = new Set()
          const view = {
            subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
            getSnapshot: () => ({archivedFilter:filter}),
          }
          window.filterArchive = value => { filter = value; listeners.forEach(fn=>fn()) }
          const rows = [
            {id:'office',title:'Office session'}, {id:'old',blank:true}, {id:'draft',blank:true,retainedBy:{mainView:1}},
            {id:'side',origin:'side'}, {id:'gone',title:'Archived'}, {id:'bot'}, {id:'room'},
          ]
          const officeList = { ids:rows.map(row=>row.id), byId:Object.fromEntries(rows.map(row=>[row.id,row])) }
          const archive = {archivedSessionIds:['gone']}
          const workspaceList = {
            listeners: new Set(),
            subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) },
            getSnapshot:()=>archive,
          }
          const root = createRoot(document.body.appendChild(document.createElement('main')))
          window.mount = roster => root.render(React.createElement(TeamSidebar, {
            embedded:true, wide:true, selectedSessionId:'main', officeList, actions:{landOn(){},workspaceList,workspaceView:()=>view},
            SidebarFooter:()=> React.createElement('aside', null, 'Libraries'),
            useRoster:pick=>pick(roster), useUi:pick=>pick({unread:{}}), useRegistry:pick=>pick({}),
            useSessions:pick=>pick({ids:['office'],byId:{office:{id:'office',title:'Office session'}}}),
            useSessionStatus:pick=>pick(new Map()), useSessionRetainInfo:(_,pick)=>pick({}), useActivity:pick=>pick({}),
          }))`, resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
        bundle:true, write:false, platform:'browser',
        define: { __SEAL_DOT_ICON__: '""', __SEAL_BOT_ROBOT_AVATARS__: '[]' },
        plugins: [{name:'stub-primitives',setup(b) {
          b.onResolve({filter:/^@deepseek-ai\/dsh-client-ui-primitives$/}, () => ({path:'stub',namespace:'mock'}))
          b.onLoad({filter:/.*/,namespace:'mock'}, () => ({contents:'module.exports = {}'}))
        }}],
      })
      interactive.setDefaultTimeout(3500)
      await interactive.addStyleTag({ content: SHELL_CSS + layout + 'main{width:320px;height:640px}' })
      await interactive.addScriptTag({content:client.outputFiles[0].text})
      await interactive.evaluate(roster => window.mount(roster), roster)
      const buttons = interactive.getByRole('tab')
      assert.equal(await buttons.nth(2).textContent(), '办公会话')
      await buttons.nth(1).click()
      assert.equal(await interactive.locator('[data-room-id=room]').isVisible(),true)
      assert.equal(await interactive.locator('[data-bot-id=bot]').isVisible(),false)
      await buttons.nth(1).press('ArrowRight')
      const office = interactive.locator('.bt-seal-folder-sessions button')
      assert.equal(await office.count(),2)
      assert.equal(await office.first().isVisible(),true)
      assert.match(await office.first().textContent(),/新会话|New session/i)
      assert.match(await office.last().textContent(),/Office session/)
      await interactive.evaluate(()=>window.filterArchive('show'))
      await office.nth(2).waitFor()
      assert.equal(await office.count(),3)
      assert.equal(await interactive.getByText('Archived',{exact:true}).locator('..').isDisabled(),true)
      await interactive.evaluate(()=>window.filterArchive('only'))
      await office.nth(1).waitFor({state:'detached'})
      assert.match(await office.first().textContent(),/Archived/)
      await buttons.nth(2).press('Home')
      assert.equal(await interactive.locator('[data-bot-id=bot]').isVisible(),true)
      assert.equal(await interactive.getByText('Libraries').isVisible(),true)
      assert.deepEqual(errors, [])
      const page = await browser.newPage({ viewport: { width: 600, height: 600 } })
      for (const width of [272, 340]) {
        await page.setContent(`<style>${SHELL_CSS}${layout}</style><aside class="seal-bot-sidebar" style="width:${width}px;height:220px">${html}</aside>`)
        const positions = await page.evaluate(() => {
          const box = element => { const rect = element.getBoundingClientRect(); return { x: rect.x, width: rect.width } }
          return ['main', 'bot'].map(id => {
            const row = document.querySelector(`[data-bot-id="${id}"]`)
            return { row: box(row), avatar: box(row.querySelector('.bt-mark')), name: box(row.querySelector('.bt-row-title')) }
          })
        })
        for (const part of ['row', 'avatar', 'name']) assert.equal(positions[0][part].x, positions[1][part].x, `${part} left edge at ${width}px`)
        assert.equal(positions[0].row.width, positions[1].row.width, `selected row width at ${width}px`)
      }
    }
  })
}
