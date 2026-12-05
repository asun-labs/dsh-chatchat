import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { assetDefines } from '../scripts/build-client.mjs'
import { chromiumLaunchOptions } from './test-environment.mjs'

test('DSH terminal tab preserves chat, chunks real input, releases control and isolates conversation switches', async t => {
  const script = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import React,{useState,useSyncExternalStore} from 'react'
    import {createRoot} from 'react-dom/client'
    import {TerminalView} from './src/client/terminal.js'
    import {createSource} from './src/client/sources.js'
    const h=React.createElement, roster=createSource({readOnly:null})
    window.setReadOnly=value=>roster.set({readOnly:value})
    const terminals=[],viewers=new Map();window.calls=[]
    const snapshot=item=>({id:item.id,state:item.state,cols:80,rows:24,sequence:0,snapshotAnsi:'READY',appearance:item.appearance})
    window.fetch=async(_url,options)=>{
      const {endpoint,payload:b}=JSON.parse(options.body);window.calls.push({endpoint,...b})
      const action=endpoint.slice('terminal-'.length),v=viewers.get(b.viewerId)
      let value={}
      if(action==='list') value={terminals:terminals.filter(x=>x.sessionId===b.sessionId)}
      else if(action==='create'){
        const item={id:b.sessionId+'_'+b.terminalId,sessionId:b.sessionId,state:'running',appearance:b.appearance};terminals.push(item)
        const viewerId='view-'+viewers.size+'-'+terminals.length;viewers.set(viewerId,{item,controlled:true});value={viewerId,snapshot:snapshot(item),controlled:true}
      }else if(action==='attach'){
        const item=terminals.find(x=>x.id===b.terminalId&&x.sessionId===b.sessionId)
        const viewerId='observe-'+Date.now();viewers.set(viewerId,{item,controlled:false});value={viewerId,snapshot:snapshot(item),controlled:false}
      }else if(action==='close') viewers.delete(b.viewerId)
      else if(action==='poll') value={info:{state:v.item.state},sequence:1,events:b.afterSequence===0?[{sequence:1,text:' fixture output'}]:[]}
      else if(action==='claim') v.controlled=true
      else if(action==='release') v.controlled=false
      else if(action==='cancel') v.item.state='exited'
      return {ok:true,json:async()=>({ok:true,value})}
    }
    function Scene(){
      const [shown,show]=useState(true),[sessionId,select]=useState('bot-a')
      return h(React.Fragment,null,
        h('button',{onClick:()=>show(!shown)},'Toggle chat'),
        h('button',{onClick:()=>select(sessionId==='bot-a'?'bot-b':'bot-a')},'Switch Bot'),
        h('section',{className:'seal-bot-session',style:{height:650}},
          shown&&h(TerminalView,{sessionId,useRoster:pick=>pick(useSyncExternalStore(roster.subscribe,roster.getSnapshot))}),
          h('div',{'data-composer-seat':''},h('textarea',{'aria-label':'Native composer',defaultValue:'native draft'}))))
    }
    createRoot(document.querySelector('main')).render(h(Scene))
  ` }, write: false, bundle: true, format: 'iife', platform: 'browser', define: assetDefines() })
  const browser = await chromium.launch(chromiumLaunchOptions(chromium))
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('http://127.0.0.1:43123/**', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('http://127.0.0.1:43123/')
  await page.addScriptTag({ content: script.outputFiles[0].text })
  await page.getByRole('button', { name: 'New terminal', exact: true }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.bt-terminal-bar button').disabled)
  assert.equal(await page.evaluate(() => window.calls.filter(x => x.endpoint === 'terminal-create').length), 0)
  assert.equal(await page.getByRole('textbox', { name: 'Native composer' }).isVisible(), false)
  await page.getByRole('button', { name: 'New terminal', exact: true }).click()
  await page.getByRole('button', { name: 'Release terminal control', exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('.xterm-rows').textContent.includes('fixture output'))
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('whoami')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.calls.filter(x => x.endpoint === 'terminal-input').map(x => x.text).join('') === 'whoami\r')
  await page.locator('.xterm-helper-textarea').evaluate(element => {
    const data = new DataTransfer()
    data.setData('text/plain', '🦭'.repeat(32001))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.waitForFunction(() => window.calls.filter(x => x.endpoint === 'terminal-input').map(x => x.text).join('') === 'whoami\r' + '🦭'.repeat(32001))
  assert(await page.evaluate(() => window.calls.filter(x => x.endpoint === 'terminal-input').every(x => new TextEncoder().encode(x.text).length <= 65536)))
  const accepted = await page.evaluate(() => window.calls.filter(x => x.endpoint === 'terminal-input').length)
  await page.locator('.xterm-helper-textarea').evaluate(element => {
    const data = new DataTransfer()
    data.setData('text/plain', 'x'.repeat(1024 * 1024 + 1))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.getByRole('alert').filter({ hasText: 'Terminal input is too large' }).waitFor()
  assert.equal(await page.evaluate(() => window.calls.filter(x => x.endpoint === 'terminal-input').length), accepted)
  await page.getByRole('button', { name: 'Take terminal control', exact: true }).click()
  await page.getByRole('button', { name: 'Release terminal control', exact: true }).click()
  const before = await page.evaluate(() => window.calls.filter(x => x.endpoint === 'terminal-input').length)
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('blocked')
  assert.equal(await page.evaluate(() => window.calls.filter(x => x.endpoint === 'terminal-input').length), before)
  await page.getByRole('button', { name: 'Take terminal control', exact: true }).click()
  await page.getByRole('button', { name: 'Release terminal control', exact: true }).waitFor()
  await page.evaluate(() => window.setReadOnly('Another host owns this team'))
  await page.waitForFunction(() => document.querySelector('.bt-terminal-bar button').disabled)
  assert.equal(await page.getByRole('button', { name: 'Take terminal control', exact: true }).isDisabled(), true)
  await page.getByRole('button', { name: 'Switch Bot', exact: true }).click()
  await page.waitForFunction(() => window.calls.some(x => x.endpoint === 'terminal-list' && x.sessionId === 'bot-b'))
  assert.equal((await page.locator('.xterm-rows').textContent()).trim(), '')
  await page.getByRole('button', { name: 'Toggle chat', exact: true }).click()
  assert.equal(await page.getByRole('textbox', { name: 'Native composer' }).inputValue(), 'native draft')
  assert.equal(await page.getByRole('textbox', { name: 'Native composer' }).isVisible(), true)
  assert.equal(await page.locator('.xterm').count(), 0)
  assert(await page.evaluate(() => window.calls.some(x => x.endpoint === 'terminal-close')))
  assert.equal(await page.evaluate(() => window.calls.filter(x => x.endpoint === 'terminal-cancel').length), 0, 'closing a tab does not stop the process')
  assert.deepEqual(errors, [])
})
