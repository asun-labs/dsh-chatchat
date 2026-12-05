import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { chromiumLaunchOptions } from './test-environment.mjs'

test('mixed Pi groups require an explicit shared permission pick and preserve ordinary groups', async t => {
  const bundle = await build({
    stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { GroupSettingsForm } from './src/client/group-settings.js'
      window.writes = []
      const bots = [{ id: 'a', name: 'Main' }, { id: 'b', name: 'Member', engine: window.pi ? 'local-pi-cli' : 'local-codex-cli' }]
      const roster = { bots, byId: Object.fromEntries(bots.map(b => [b.id, b])), mainBotIds: ['a'], permissions: {
        defaultPreset: 'workspace-write', options: ['read-only', 'workspace-write', 'danger-full-access'].map(value => ({ value }))
      } }
      function Scene() {
        const [room, setRoom] = useState({ id: 'r', name: 'Mixed', members: ['a', 'b'], admin: 'a', mode: 'everyone', permission: window.saved })
        return React.createElement(GroupSettingsForm, { room, roster, run: p => p, actions: {
          updateRoom: async (id, patch) => { window.writes.push(patch); setRoom(old => ({ ...old, ...patch, permission: patch.permission === null ? undefined : patch.permission })); return true }
        } })
      }
      createRoot(document.querySelector('main')).render(React.createElement(Scene))
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife',
    define: { 'process.env.NODE_ENV': '"production"', __SEAL_DOT_ICON__: '""' },
  })
  const browser = await chromium.launch(chromiumLaunchOptions(chromium))
  t.after(() => browser.close())
  for (const scenario of [{ pi: true }, { pi: false }, { pi: true, saved: 'workspace-write' }]) {
    const page = await browser.newPage()
    try {
      await page.setContent('<main></main>')
      await page.evaluate(s => Object.assign(window, s), scenario)
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      const toggle = page.getByRole('switch', { name: 'Same for every member' })
      if (scenario.saved) {
        await toggle.click()
        assert.deepEqual(await page.evaluate(() => window.writes), [{ permission: null }])
        continue
      }
      await toggle.click()
      if (!scenario.pi) {
        await page.waitForFunction(() => window.writes.length === 1)
        assert.deepEqual(await page.evaluate(() => window.writes), [{ permission: 'workspace-write' }])
        continue
      }
      await page.getByRole('button', { name: 'Full access', exact: true }).waitFor()
      assert.deepEqual(await page.evaluate(() => window.writes), [], 'enabling shared permissions must not silently elevate access')
      assert.equal(await page.getByRole('button', { name: 'Workspace', exact: true }).count(), 0)
      await toggle.click()
      assert.deepEqual(await page.evaluate(() => window.writes), [], 'cancelling an unpicked override must not write')
      await toggle.click()
      await page.getByRole('button', { name: 'Full access', exact: true }).click()
      await page.waitForFunction(() => window.writes.length === 1)
      assert.deepEqual(await page.evaluate(() => window.writes), [{ permission: 'danger-full-access' }])
    } finally { await page.close() }
  }
})
