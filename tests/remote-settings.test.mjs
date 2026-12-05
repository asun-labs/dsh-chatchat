import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { assetDefines } from '../scripts/build-client.mjs'
import { chromiumLaunchOptions } from './test-environment.mjs'

test('remote settings require explicit start, display offers once and revoke through the Host', async t => {
  const script = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import React,{useState} from 'react'
    import {createRoot} from 'react-dom/client'
    import {RemoteSettings} from './src/client/remote-settings.js'
    const h=React.createElement,state={running:false,address:null,addresses:['127.0.0.1'],devices:[]}
    window.calls=[];let next=0
    window.fetch=async(_url,options)=>{
      const {endpoint,payload}=JSON.parse(options.body);window.calls.push({endpoint,payload})
      let value={}
      if(endpoint==='remote-state')value=structuredClone(state)
      if(endpoint==='remote-start'){state.running=true;state.address={address:payload.host,port:44237}}
      if(endpoint==='remote-stop'){state.running=false;state.address=null}
      if(endpoint==='remote-create-device'){
        const id='device-'+(++next),device={id,name:payload.name,createdAt:1,expiresAt:Date.now()+60000};state.devices.push(device)
        value={...device,endpoint:'ws://127.0.0.1:44237/chatchat',deviceId:id,publicKeyB64:'public-fixture',token:'fixture-secret-token-never-persisted'}
      }
      if(endpoint==='remote-revoke-device')state.devices=state.devices.filter(d=>d.id!==payload.deviceId)
      return {ok:true,json:async()=>({ok:true,value})}
    }
    const Section=({title,children})=>h('section',null,h('h3',null,title),children)
    const Row=({label,hint,children})=>h('div',null,h('span',null,label),h('p',null,hint),children)
    function Scene(){const[shown,show]=useState(true),[error,setError]=useState('');return h(React.Fragment,null,
      h('button',{onClick:()=>show(!shown)},'Toggle settings'),h('output',null,error),
      shown&&h(RemoteSettings,{Section,Row,run:async promise=>{try{await promise;setError('');return true}catch(e){setError(e.message);return false}}}))}
    createRoot(document.querySelector('main')).render(h(Scene))
  ` }, write: false, bundle: true, format: 'iife', platform: 'browser', define: assetDefines() })
  const browser = await chromium.launch(chromiumLaunchOptions(chromium))
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('http://127.0.0.1:43123/**', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
  await page.goto('http://127.0.0.1:43123/')
  await page.addScriptTag({ content: script.outputFiles[0].text })
  const start = page.getByRole('button', { name: 'Start remote connection', exact: true })
  await start.waitFor()
  await page.waitForFunction(() => window.calls.some(c => c.endpoint === 'remote-state'))
  assert.equal(await page.evaluate(() => window.calls.some(c => c.endpoint === 'remote-start')), false)
  const create = page.getByRole('button', { name: 'Create connection credentials', exact: true })
  assert.equal(await create.isDisabled(), true)
  await start.click()
  await page.getByRole('button', { name: 'Stop remote connection', exact: true }).waitFor()
  await page.getByRole('textbox', { name: 'Device name', exact: true }).fill('Phone')
  await create.click()
  const credentials = page.getByRole('textbox', { name: 'Connection credentials', exact: true })
  await credentials.waitFor()
  const offer = JSON.parse(await credentials.inputValue())
  assert.deepEqual(Object.keys(offer).sort(), ['deviceId', 'endpoint', 'publicKeyB64', 'token'])
  assert.equal(offer.deviceId, 'device-1')
  await page.getByRole('button', { name: 'Revoke', exact: true }).click()
  await credentials.waitFor({ state: 'detached' })
  await page.getByRole('textbox', { name: 'Device name', exact: true }).fill('Tablet')
  await create.click()
  await credentials.waitFor()
  await page.getByRole('button', { name: 'Toggle settings', exact: true }).click()
  await page.getByRole('button', { name: 'Toggle settings', exact: true }).click()
  await page.getByText('Tablet', { exact: true }).waitFor()
  assert.equal(await credentials.count(), 0)
  await page.getByRole('button', { name: 'Stop remote connection', exact: true }).click()
  await start.waitFor()
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.endpoint === 'remote-start').length), 1)
  assert.equal(await page.evaluate(() => window.calls.filter(c => c.endpoint === 'remote-stop').length), 1)
  assert.deepEqual(errors, [])
})
