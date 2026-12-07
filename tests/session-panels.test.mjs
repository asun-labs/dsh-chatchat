import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { desktopRequire } from './test-environment.mjs'

const require = createRequire(import.meta.url)
const { SlotCore } = await import(pathToFileURL(desktopRequire.resolve('@deepseek-ai/dsh-client-ui-slots')).href)
const result = await build({ entryPoints: ['src/client/session-panels.jsx'], bundle: true, write: false,
  format: 'cjs', platform: 'node', external: ['react'], logLevel: 'silent' })
const module = { exports: {} }
runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, require })
const { installSessionPanels, BotChatView } = module.exports

test('native panel aliases retain injection, projections, images, HMR and cleanup without draft writers', async t => {
  const core = new SlotCore()
  core.register({ name: 'root', children: {
    'seal.bot.panel': { kind: 'single', scope: 'session' },
    'conversation.session': { kind: 'single', scope: 'session' },
    'conversation.view': { kind: 'list', scope: 'session' },
    'conversation.composer.dock': { kind: 'list', scope: 'session' },
  } }, () => null)
  const releases = []
  const slots = { entries: key => core.entries(key), subscribe: (key, listener) => core.subscribe(key, listener),
    register: (entry, component) => core.register(entry, component),
    inject: (_, install) => releases.push(install()),
  }
  installSessionPanels({ slots })
  assert.equal(core.entries('seal.bot.panel').length, 0)
  const store = {}, injection = () => ({ openView() {} }), trajectoryInjection = () => ({ loadOlder() {} })
  const removeSession = core.register({ name: 'conversation.session', store, inject: injection }, () => null)
  const NativeTrajectory = props => React.createElement('div', { 'data-native-trajectory': '' }, props.renderSlot('conversation.trajectory.images', { src: 'image' }))
  const removeTrajectory = core.register({ name: 'conversation.view', id: 'trajectory', locale: 'trajectory',
    inject: trajectoryInjection, children: { 'conversation.trajectory.images': { kind: 'single', scope: 'session' } },
  }, NativeTrajectory)
  const NativeImage = () => null
  const removeImage = core.register({ name: 'conversation.trajectory.images' }, NativeImage)
  const Activity = () => null, Usage = () => null
  const removeActivity = core.register({ name: 'conversation.composer.dock', id: 'activity', order: 0, locale: 'chat', inject: injection }, Activity)
  const removeUsage = core.register({ name: 'conversation.composer.dock', id: 'usage', order: 1, locale: 'chat', inject: injection }, Usage)
  core.register({ name: 'conversation.composer.dock', id: 'usage', priority: -100 }, () => null)
  const tick = () => new Promise(resolve => setImmediate(resolve))
  await tick()
  const panel = core.entries('seal.bot.panel')[0]
  assert.equal(panel.store, store)
  assert.equal(panel.inject, injection)
  const trajectory = core.entries('seal.bot.trajectory')[0]
  assert.equal(trajectory.inject, trajectoryInjection)
  assert.equal(trajectory.locale, 'trajectory')
  assert.equal(core.entries('seal.bot.trajectory.images')[0].component, NativeImage)
  const element = trajectory.component({ renderSlot: (name, owner) => ({ name, owner }) })
  assert.equal(element.type, NativeTrajectory)
  assert.equal(element.props.renderSlot('conversation.trajectory.images', {}).name, 'seal.bot.trajectory.images')
  assert.deepEqual(core.entries('seal.bot.stats').map(entry => entry.component), [Activity, Usage])
  assert.equal(core.entries('seal.bot.stats')[1].inject, injection)
  assert.equal(BotChatView({ renderSlot: (name, props) => ({ name, props }) }).props.view, 'chat')

  const dom = new JSDOM('<main></main>')
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act })
    dom.window.close()
  })
  let pressure = { projectedTokens: 9, contextWindow: 100 }, request = null
  const calls = [], actions = { completeViewRequest() {} }
  const render = view => act(async () => root.render(React.createElement(panel.component, {
    view, actions, useStore: select => select({ viewRequest: request }), useProjection: () => pressure,
    renderSlot: (name, owner) => { calls.push([name, owner]); return React.createElement('div', { 'data-slot': name }) },
  })))
  await render('stats')
  assert.match(document.body.textContent, /Context 9%/)
  assert.ok(document.querySelector('[data-slot="seal.bot.stats"]'))
  pressure = { projectedTokens: 42, contextWindow: 100 }
  await render('stats')
  assert.match(document.body.textContent, /Context 42%/)
  request = { view: 'trajectory', focus: 'tool-7' }
  await render('trajectory')
  assert.equal(calls.at(-1)[1].viewRequest, request)
  assert.equal(calls.at(-1)[1].completeViewRequest, actions.completeViewRequest)
  assert.equal(document.querySelector('[data-slot="seal.bot.stats"]'), null)

  removeImage(); removeTrajectory(); removeUsage()
  await tick()
  assert.equal(core.entries('seal.bot.trajectory').length, 0)
  assert.equal(core.entries('seal.bot.stats').length, 1)
  const replacement = () => null
  const removeReplacement = core.register({ name: 'conversation.view', id: 'trajectory' }, replacement)
  await tick()
  assert.equal(core.entries('seal.bot.trajectory')[0].component({}).type, replacement)
  releases.reverse().forEach(off => off?.())
  assert.equal(core.entries('seal.bot.panel').length, 0)
  assert.equal(core.entries('seal.bot.stats').length, 0)
  removeReplacement(); removeActivity(); removeSession()
})
