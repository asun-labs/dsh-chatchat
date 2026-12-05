import { createElement as h, useEffect, useRef, useState } from 'react'
import { call } from './api.js'
import { t } from './i18n.js'

const css = `
.bt-terminal{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;color:var(--bt-ink);background:var(--bt-main)}
.bt-terminal-bar{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:12px 16px;flex:none}
.bt-terminal-bar select{min-width:100px;max-width:220px;height:36px;border:1px solid var(--bt-line);border-radius:10px;background:var(--bt-main);color:inherit;padding:0 8px;font:inherit}
.bt-terminal-bar button:disabled{opacity:.45;cursor:default}
.bt-terminal-note,.bt-terminal-error{padding:0 16px 10px;font-size:12px;color:var(--bt-ink-2);flex:none}
.bt-terminal-error{color:var(--bt-ink)}
.bt-terminal-seat{flex:1;min-height:160px;min-width:0;padding:8px;background:#000;overflow:hidden}
.seal-bot-session:has([data-chatchat-terminal]) [data-composer-seat]{display:none}
`

export function TerminalView({ sessionId, useRoster }) {
  const seat = useRef(null)
  const commands = useRef(null)
  const readOnly = useRoster(state => state.readOnly)
  const [state, setState] = useState({ terminals: [], selected: '', controlled: false, status: '', error: '', busy: true })
  useEffect(() => {
    let active = true, viewer, renderer, initialAppearance, generation = 0, cursor = 0, controlled = false, busy = false, queuedInput = 0, input = Promise.resolve()
    const abort = new AbortController(), waits = new Set()
    const update = value => { if (active) setState(old => ({ ...old, ...value })) }
    update({ terminals: [], selected: '', controlled: false, status: '', error: '', busy: true })
    const rpc = (action, payload = {}) => call(`terminal-${action}`, { sessionId, ...payload }, abort.signal)
    const releaseViewer = id => { if (id) void call('terminal-close', { sessionId, viewerId: id }).catch(() => {}) }
    const failure = error => {
      if (!active) return
      controlled = false
      renderer?.setControl(false)
      update({ error: error.message ?? String(error), controlled: false })
    }
    const send = (action, payload) => {
      const target = viewer
      const bytes = action === 'input' ? new TextEncoder().encode(payload.text).length : 0
      queuedInput += bytes
      input = input.then(async () => {
        if (active && controlled && target && viewer === target) await rpc(action, { viewerId: target, ...payload })
      }).catch(failure).finally(() => { queuedInput -= bytes })
      return input
    }
    const pause = () => new Promise(resolve => {
      const done = () => { clearTimeout(timer); waits.delete(done); resolve() }
      const timer = setTimeout(done, 250)
      waits.add(done)
    })
    async function poll(id, version) {
      try {
        while (active && viewer === id && version === generation) {
          const result = await rpc('poll', { viewerId: id, afterSequence: cursor })
          if (!active || viewer !== id || version !== generation) return
          if (result.snapshot) {
            renderer.setControl(false)
            await renderer.restore(result.snapshot)
            if (!active || viewer !== id || version !== generation) return
            renderer.setControl(controlled)
            cursor = result.snapshot.sequence
          }
          for (const event of result.events) {
            if (!active || viewer !== id || version !== generation) return
            if (event.sequence <= cursor) continue
            await renderer.write(event.text)
            cursor = event.sequence
          }
          update({ status: result.info.state })
          if (result.info.state !== 'running') {
            controlled = false; renderer.setControl(false)
            update({ controlled: false })
          }
          await pause()
        }
      } catch (error) {
        if (active && viewer === id && version === generation) { viewer = undefined; releaseViewer(id); update({ status: '' }); failure(error) }
      }
    }
    async function open(action, terminalId) {
      const version = ++generation
      const previous = viewer
      viewer = undefined; controlled = false; renderer.setControl(false)
      releaseViewer(previous)
      update({ controlled: false, status: '', error: '' })
      const result = await rpc(action, { terminalId, ...(action === 'create' ? { appearance: initialAppearance, cols: 80, rows: 24 } : {}) })
      if (!active || version !== generation) { releaseViewer(result.viewerId); return }
      viewer = result.viewerId
      try { await renderer.write(''); await renderer.restore(result.snapshot) }
      catch (error) { if (viewer === result.viewerId) viewer = undefined; releaseViewer(result.viewerId); throw error }
      if (!active || version !== generation) return
      cursor = result.snapshot.sequence
      controlled = result.controlled
      renderer.setControl(controlled)
      update({ selected: result.snapshot.id, controlled, status: result.snapshot.state })
      void poll(viewer, version)
    }
    async function load() {
      const result = await rpc('list')
      if (!active) return
      update({ terminals: result.terminals })
      if (!viewer) {
        const live = result.terminals.find(item => item.state === 'running')
        if (live) await open('attach', live.id)
      }
    }
    const run = async operation => {
      if (busy || !active) return
      busy = true; update({ busy: true, error: '' })
      try { await operation() } catch (error) { failure(error) }
      finally { busy = false; update({ busy: false }) }
    }
    void import('../core/client/terminal.js').then(({ mountTerminal }) => {
      if (!active) return
      renderer = mountTerminal(seat.current, {
        onInput: text => {
          if (queuedInput + new TextEncoder().encode(text).length > 1024 * 1024) { failure(new Error(t('Terminal input is too large or still queued. Inspect the prompt before trying again.'))); return }
          for (const chunk of text.match(/[\s\S]{1,16000}/gu) ?? []) void send('input', { text: chunk })
        },
        onResize: size => send('resize', size), onError: failure,
      })
      initialAppearance = renderer.appearance()
      commands.current = {
        suspend() {
          generation++
          const old = viewer
          viewer = undefined; controlled = false; renderer.setControl(false); releaseViewer(old)
          update({ controlled: false, status: '' })
        },
        refresh: () => run(load),
        create: () => run(async () => { await open('create', crypto.randomUUID()); await load() }),
        select: id => run(() => open('attach', id)),
        control: () => run(async () => {
          if (!viewer) return
          if (controlled) {
            controlled = false; renderer.setControl(false); update({ controlled: false })
            await rpc('release', { viewerId: viewer })
          } else {
            await rpc('claim', { viewerId: viewer })
            controlled = true; renderer.setControl(true); update({ controlled: true })
          }
        }),
        stop: () => run(async () => { if (viewer) { await rpc('cancel', { viewerId: viewer }); controlled = false; renderer.setControl(false); update({ controlled: false }) } }),
      }
      void run(load)
    }).catch(error => { failure(error); update({ busy: false }) })
    return () => {
      active = false; generation++; commands.current = null
      abort.abort()
      for (const done of waits) done()
      releaseViewer(viewer)
      renderer?.dispose()
    }
  }, [sessionId])
  useEffect(() => { if (readOnly) commands.current?.suspend() }, [readOnly])
  const selected = state.terminals.some(item => item.id === state.selected)
  return h('section', { className: 'bt-terminal', 'data-chatchat-terminal': '', 'aria-label': t('ChatChat Terminal') },
    h('style', null, css),
    h('div', { className: 'bt-terminal-bar' },
      h('select', { 'aria-label': t('Choose terminal'), value: selected ? state.selected : '', disabled: state.busy, onChange: event => commands.current?.select(event.target.value) },
        !selected && h('option', { value: '' }, t('Choose terminal')),
        state.terminals.map((item, index) => h('option', { key: item.id, value: item.id }, `${t('Terminal')} ${index + 1} · ${t(item.state)}`))),
      h('button', { className: 'bt-soft', disabled: state.busy || !!readOnly, onClick: () => commands.current?.create() }, t('New terminal')),
      h('button', { className: 'bt-soft', disabled: state.busy, onClick: () => commands.current?.refresh() }, t('Refresh')),
      h('button', { className: 'bt-soft', disabled: state.busy || !!readOnly || state.status !== 'running', onClick: () => commands.current?.control() }, t(state.controlled ? 'Release terminal control' : 'Take terminal control')),
      h('button', { className: 'bt-soft', disabled: state.busy || !state.controlled || state.status !== 'running', onClick: () => commands.current?.stop() }, t('Stop terminal'))),
    h('div', { className: 'bt-terminal-note', role: 'status' }, t(state.status === 'running' ? state.controlled ? 'Terminal input enabled' : 'Terminal is read-only' : state.status ? 'Terminal has stopped' : 'Create a local terminal in this conversation’s working folder.'), ' ', t('Closing this view keeps the terminal running.')),
    state.error && h('div', { className: 'bt-terminal-error', role: 'alert' }, state.error),
    h('div', { className: 'bt-terminal-seat', ref: seat }))
}
