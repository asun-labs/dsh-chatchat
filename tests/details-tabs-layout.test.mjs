import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { SHELL_CSS } from '../src/client/styles.js'
import { chromiumLaunchOptions } from './test-environment.mjs'

test('right panel tabs stay on one accessible row in English and Chinese at narrow widths', async t => {
  const browser = await chromium.launch(chromiumLaunchOptions(chromium))
  t.after(() => browser.close())
  const page = await browser.newPage()
  for (const labels of [
    ['Details', 'Browser', 'Trajectory', 'ChatChat Terminal', 'Computer'],
    ['详情', '浏览器', '轨迹', 'ChatChat 终端', '电脑'],
  ]) {
    await page.setContent(`<style>${SHELL_CSS}</style><aside class="bt-panel"><div class="bt-panel-view">
      <div class="bt-tabs" role="tablist">${labels.map(label => `<button class="bt-tab" role="tab">${label}</button>`).join('')}</div>
    </div></aside>`)
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important}body{margin:0}' })
    for (const width of [1100, 390, 260]) {
      await page.setViewportSize({ width, height: 700 })
      await page.locator('aside').evaluate((el, width) => el.style.setProperty('--bt-panel-w', `${Math.min(width, 320)}px`), width)
      for (const label of labels) {
        const button = page.getByRole('tab', { name: label, exact: true })
        await button.evaluate(el => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
        const box = await button.boundingBox()
        const row = await page.getByRole('tablist').boundingBox()
        assert(box.x >= row.x - 1 && box.x + box.width <= row.x + row.width + 1, `${label} reachable at ${width}`)
      }
      const tops = await page.getByRole('tab').evaluateAll(buttons => buttons.map(button => button.offsetTop))
      assert.equal(new Set(tops).size, 1)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    }
  }
})
