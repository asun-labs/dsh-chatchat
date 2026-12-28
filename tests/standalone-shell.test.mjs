import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { standaloneSurface, embeddedSurface } from '../src/client/surface.js'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { nativeSlotCore, desktopRequire, productRoot } from './test-environment.mjs'
import { nativeCode } from './native-code.mjs'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { build } = require('esbuild')
const result = await build({ entryPoints: ['src/client/standalone-shell.jsx'], bundle: true, write: false,
  format: 'cjs', platform: 'node', external: ['react'] })
const module = { exports: {} }
runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, require })

test('standalone takes over complete public shell and returns exact original width', () => {
  const rows = []
  const modes = []
  let width = 317
  const root = { getSnapshot: () => ({ layoutInfo: { sidebar: width } }), actions: { setSidebar: value => { width = value } } }
  const selected = []
  const ctx = { layout: { selectPanel: id => selected.push(id) }, slots: {
    inject: (_, factory) => factory(),
    entries: name => name === 'root' ? [{ store: { create: () => root } }] : [],
    register: (options, component) => {
      const row = { options, component }; rows.push(row)
      return () => rows.splice(rows.indexOf(row), 1)
    },
  } }
  const Panel = () => null
  const leave = module.exports.installStandaloneShell(ctx, Panel, { setSurface: mode => modes.push(mode) })
  assert.equal(width, 0)
  assert.deepEqual(selected, [null])
  assert.deepEqual(rows.map(row => row.options.name), ['shell.leading', 'main'])
  const main = rows.find(row => row.options.name === 'main')
  assert.equal(main.options.key, 'conversation')
  const element = React.Children.toArray(main.component().props.children).find(child => child.type === Panel)
  assert.equal(element.type, Panel)
  assert.equal(element.props.standalone, true)
  element.props.onLeaveOfficeMode()
  assert.deepEqual(modes, ['agent'])
  leave()
  assert.equal(width, 317)
  assert.equal(rows.length, 0)
})

test('independent install starts ChatChat; explicit host starts in host mode', () => {
  let mode = 'agent'
  const storage = { setItem: (_, value) => { mode = value } }
  assert.equal(standaloneSurface(storage).mode, 'bot')
  assert.equal(mode, 'bot')
  assert.equal(embeddedSurface(storage).mode, 'agent')
})

test('top navigation launcher enters the full surface without a footer or embedded panel', async () => {
  const dom = new JSDOM('<main></main>')
  const before = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  const rows = [], modes = []
  const ctx = { slots: { inject: (_, factory) => factory(), register: (options, component) => { rows.push({ options, component }) } } }
  try {
    const Icon = () => null
    module.exports.installStandaloneLauncher(ctx, { setSurface: mode => modes.push(mode) }, Icon)
    assert.deepEqual(rows.map(row => row.options.name), ['main', 'sidebar.panellist'])
    assert.equal(rows[1].options.label, 'ChatChat')
    assert.equal(rows[1].options.id, rows[0].options.key)
    assert.equal(rows[1].component, Icon)
    await act(async () => root.render(React.createElement(rows[0].component)))
    assert.deepEqual(modes, ['bot'])
    assert.equal(document.querySelector('main').textContent, '')
    await act(async () => root.unmount())
    assert.deepEqual(modes, ['bot'], 'launcher unmount must not undo the full takeover')
  } finally {
    Object.assign(globalThis, { window: before.window, document: before.document, IS_REACT_ACT_ENVIRONMENT: before.act })
    dom.window.close()
  }
})

let settingsAvailable = false
try { desktopRequire.resolve('@deepseek-ai/dsh-client-ui-settings-general/client'); settingsAvailable = true } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error }
const optionalSdkAbsent = !settingsAvailable && (!process.env.DSH_HARNESS || resolve(process.env.DSH_HARNESS) === resolve(productRoot))
test('standalone keeps the installed Native settings trigger and body portal for menu and direct-store requests', {
  skip: optionalSdkAbsent ? 'Native settings bundle is optional; run with an explicit matching DSH_HARNESS' : false,
}, async () => {
  assert.ok(settingsAvailable, 'An explicit DSH_HARNESS must provide the matching Native settings bundle')
  const dom = new JSDOM('<head></head><body><main></main></body>')
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const reactDom = await import('react-dom'), jsx = await import('react/jsx-runtime')
  const SlotCore = nativeSlotCore()
  const stores = desktopRequire('@deepseek-ai/dsh-client-store')
  const native = nativeCode(readFileSync(desktopRequire.resolve('@deepseek-ai/dsh-client-ui-settings-general/client'), 'utf8'))
  const classes = new Function(`return (${native.value('SettingsRoot_module_css_default')})`)()
  // Execute installed SettingsRoot/Panel and its real store. Glyphs, connection and
  // update decorations are unrelated; the trigger and modal are not substituted.
  const api = new Function('react', 'react_dom', 'react_jsx_runtime', '_deepseek_ai_dsh_client_store', '_deepseek_ai_dsh_client_ui_primitives', 'document', 'window', `
    const _deepseek_ai_dsh_client_ui_primitives_client = _deepseek_ai_dsh_client_ui_primitives;
    const SettingsRoot_module_css_default = ${JSON.stringify(classes)};
    const RECOVERY_CONFIRMATION_MS = ${native.value('RECOVERY_CONFIRMATION_MS')};
    const CONNECTING_MIN_VISIBLE_MS = ${native.value('CONNECTING_MIN_VISIBLE_MS')};
    const clsx = (...values) => values.filter(Boolean).join(' ');
    const navIcon = () => null, DesktopUpdateIndicator = () => null;
    ${['createSettingsShellStore', 'SettingsPanel', 'SettingsRoot'].map(name => native.function(name)).join('\n')}
    return { SettingsRoot, store: createSettingsShellStore().create() };
  `)(React, reactDom, jsx, stores, { Tooltip: ({ children }) => children, ConnectionIndicator: () => null, IconCloseOutlineRegular: () => null, useModalLayer() {} }, document, window)
  const state = api.store
  const core = new SlotCore()
  let width = 317
  core.register({ name: 'root', store: { create: () => ({ getSnapshot: () => ({ layoutInfo: { sidebar: width } }), actions: { setSidebar: value => { width = value } } }) }, children: {
    sidebar: { kind: 'single', scope: 'root' }, 'shell.leading': { kind: 'single', scope: 'root' }, main: { kind: 'keyed', scope: 'root' },
  } }, () => null)
  const props = { wide: false, useDocumentPortal: () => ({ children }) => reactDom.createPortal(children, document.body), reconnect() {}, openDesktopUpdate() {},
    useStore: select => select(React.useSyncExternalStore(listener => state.subscribe(listener), () => state.getSnapshot())), actions: state.actions,
    useConnectionState: select => select('connected'), useSections: select => select([{ id: 'desktop', label: 'Desktop settings' }]),
    useOnboardingSteps: select => select([]), useSessions: select => select({ phase: 'ready', byId: { fixture: { retainedBy: { mainView: 1 }, blank: false } } }),
    useDesktopUpdate: select => select({ presentation: { phase: 'idle' } }), useShortcuts: select => select([]), t: key => key,
    renderFactorySlot(name, _owner, options) {
      if (name === 'settings.section.view') return React.createElement('div', { 'data-native-settings-content': '' }, 'Native desktop settings')
      return options?.fallback
    },
    renderSlot(name, _owner, options) {
      if (options?.fallback) return options.fallback
      if (name === 'settings.trigger' || name === 'settings.close') return React.createElement('span', { 'data-slot': name }, name)
      if (name === 'settings.section') return React.createElement('div', { 'data-native-settings-content': '' }, 'Native desktop settings')
      return null
    },
  }
  core.register({ name: 'sidebar' }, () => React.createElement(api.SettingsRoot, props))
  const releases = [], ctx = { layout: { selectPanel() {} }, slots: {
    inject(_name, install) { const release = install(); releases.push(release); return release },
    entries: name => core.entries(name), register: (options, component) => core.register(options, component),
  } }
  const isolated = { exports: {} }
  runInNewContext(result.outputFiles[0].text, { module: isolated, exports: isolated.exports, require, document, window })
  const root = createRoot(document.querySelector('main'))
  let leave
  const render = () => React.createElement(React.Fragment, null,
    React.createElement('div', { 'data-slot': 'sidebar', style: { display: 'contents' } }, React.createElement(core.entries('sidebar')[0].component)),
    core.entries('main')[0] ? React.createElement(core.entries('main')[0].component) : null)
  try {
    leave = isolated.exports.installStandaloneShell(ctx, () => null, { setSurface() {} })
    await act(async () => root.render(render()))
    assert.equal(width, 0)
    const trigger = document.querySelector('[data-slot="settings.trigger"]')?.closest('button')
    assert.ok(trigger, 'the real Native trigger must stay mounted even at width zero')
    // The desktop menu's existing SettingsRequests clicks this public trigger.
    await act(async () => trigger.click())
    assert.ok(document.querySelector('[data-shortcut-modal="settings"] [data-native-settings-content]'))
    assert.equal(document.querySelector('[data-shortcut-modal="settings"]').closest('[data-slot="sidebar"]'), null, 'Native Portal stays outside the concealed sidebar')
    assert.equal(window.getComputedStyle(document.querySelector('[data-slot="sidebar"]')).visibility, 'hidden')
    assert.equal(window.getComputedStyle(document.querySelector('[data-shortcut-modal="settings"]')).visibility, 'visible')
    await act(async () => document.querySelector('[data-slot="settings.close"]').closest('button').click())
    assert.equal(document.querySelector('[data-shortcut-modal="settings"]'), null)
    await act(async () => state.actions.openSection('desktop'))
    assert.ok(document.querySelector('[data-shortcut-modal="settings"] [data-native-settings-content]'), 'the shortcut/direct-store path uses the same mounted Native component')
    await act(async () => state.actions.close())
    leave(); leave = null
    assert.equal(width, 317)
    await act(async () => root.render(render()))
    assert.equal(window.getComputedStyle(document.querySelector('[data-slot="sidebar"]')).visibility, 'visible', 'leaving standalone restores Native navigation')
  } finally {
    leave?.()
    await act(async () => root.unmount())
    Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act })
    dom.window.close()
  }
})
