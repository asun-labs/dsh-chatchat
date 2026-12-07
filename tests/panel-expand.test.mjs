import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { assetDefines } from '../scripts/build-client.mjs'
import { chromiumLaunchOptions } from './test-environment.mjs'

test('Bot and group panels expand without remounting their trajectory, restore width, and keep controls in every view', async t => {
  const script = await build({
    stdin: { resolveDir: import.meta.dirname, contents: `
      import React, {useState} from 'react'
      import {createRoot} from 'react-dom/client'
      import {BotPanel, BROWSER_CSS} from '../src/client/browser-pane.js'
      import {SHELL_CSS} from '../src/client/styles.js'
      const h=React.createElement, style=document.createElement('style')
      style.textContent=SHELL_CSS+BROWSER_CSS
      document.head.append(style)
      const bot={id:'bot',name:'Researcher',role:'Assistant',instructions:'',parts:[]}
      const room={id:'room',name:'Project',members:['bot'],parts:[]}
      const roster={byId:{bot},roomsById:{room},bots:[bot],rooms:[room],exchangeTurns:{},memory:false,models:[],browser:true}
      window.guests=[]; window.mounts=0
      function Trajectory(){
        React.useEffect(()=>{window.mounts++},[])
        return h('div',{'data-trajectory':'',style:{height:'100%',overflow:'auto'}},h('div',{style:{height:1600}},'Existing native trajectory seat'))
      }
      function Scene(){
        const [pane,setPane]=useState({id:'bot',view:'details',tab:'trajectory'})
        window.openPanel=id=>setPane({id,view:'details',tab:'trajectory'})
        const actions={
          closePanel:()=>setPane(null),closeOverlay:()=>setPane(null),
          setPanelView:view=>setPane(p=>({...p,view})),
          browserEnsure(){},browserActivate(){},browserShow:(id,rect)=>window.guests.push({id,rect}),
        }
        return pane&&h(BotPanel,{
          pane,room:window.innerWidth-272,overlay:window.innerWidth<800,roster,actions,
          useSessions:pick=>pick({byId:{}}), useSessionStatus:pick=>pick(new Map()),
          useActivity:pick=>pick({}),useWork:pick=>pick({bots:{},rooms:{},approvals:[]}),
          useBrowserTabs:pick=>pick(window.withBrowser?{bot:{ids:['page'],active:'page'}}:{}),
          useBrowserPages:pick=>pick({page:{url:'https://fixture.invalid',title:'Fixture browser'}}),
          renderSessionPanel:(_id,view)=>view==='trajectory'?h(Trajectory):h('span',null,'Statistics'),
        })
      }
      createRoot(document.querySelector('main')).render(h(Scene))
    ` },
    write: false, bundle: true, format: 'iife', platform: 'browser', define: assetDefines(),
    external: ['@deepseek-ai/dsh-client-ui-primitives'],
  })
  const browser = await chromium.launch(chromiumLaunchOptions(chromium))
  t.after(() => browser.close())
  for (const withBrowser of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('http://127.0.0.1:43123/**', route => route.fulfill({ contentType: 'text/html', body: '<style>body{margin:0}*,*::before,*::after{animation:none!important;transition:none!important}</style><main></main>' }))
    await page.goto('http://127.0.0.1:43123/')
    await page.evaluate(withBrowser => {
      window.withBrowser=withBrowser
      window.require=()=>new Proxy({}, {get:()=>()=>null})
    }, withBrowser)
    // Use the production storage key rather than depending on an earlier user's preferences.
    const { STORAGE } = await import('../src/client/storage.js')
    await page.evaluate(key => localStorage.setItem(key, '440'), STORAGE.browserWidth)
    await page.addScriptTag({ content: script.outputFiles[0].text })
    const panel = page.getByRole('complementary')
    await page.getByRole('button', { name: 'Expand panel', exact: true }).waitFor()
    const originalWidth = (await panel.boundingBox()).width
    assert.equal(originalWidth, 440)
    await page.locator('[data-trajectory]').evaluate(el => { el.scrollTop=210; window.trajectoryNode=el })
    await page.getByRole('button', { name: 'Expand panel', exact: true }).click()
    assert.equal((await panel.boundingBox()).width, 1200)
    assert.equal(await page.getByRole('separator', { name: 'Resize panel' }).count(), 0)
    assert.equal(await page.evaluate(() => document.querySelector('[data-trajectory]')===window.trajectoryNode), true)
    assert.equal(await page.locator('[data-trajectory]').evaluate(el => el.scrollTop), 210)
    assert.equal(await page.evaluate(() => window.mounts), 1)
    await page.getByRole('button', { name: 'Restore panel', exact: true }).click()
    assert.equal((await panel.boundingBox()).width, originalWidth)
    if (withBrowser) {
      await page.getByRole('button', { name: 'Expand panel', exact: true }).click()
      await page.getByRole('tab', { name: 'Fixture browser' }).click()
      await page.waitForFunction(() => window.guests.some(g=>g.id==='page'&&g.rect?.width>1100))
      assert.equal((await page.locator('.bt-panel-browser').boundingBox()).width, 1200)
      await page.getByRole('button', { name: 'Restore panel', exact: true }).click()
      await page.waitForFunction(() => window.guests.at(-1)?.rect?.width<600)
      await page.getByRole('tab', { name: 'Researcher', exact: true }).click()
    }
    await page.getByRole('button', { name: 'Edit Bot', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: 'Expand panel', exact: true }).count(), 1)
    await page.evaluate(() => window.openPanel('room'))
    await page.getByRole('button', { name: 'Expand panel', exact: true }).click()
    assert.equal((await panel.boundingBox()).width, 1200)
    await page.setViewportSize({ width: 390, height: 700 })
    assert.equal((await panel.boundingBox()).width, 390)
    await page.getByRole('button', { name: 'Restore panel', exact: true }).click()
    assert.equal(await panel.getAttribute('data-expanded'), null)
    const close = page.getByRole('button', { name: 'Close details', exact: true })
    await close.click()
    assert.equal(await panel.count(), 0)
    assert.deepEqual(errors, [])
    await page.close()
  }
})
