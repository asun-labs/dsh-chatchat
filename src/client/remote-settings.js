import { createElement as h, useEffect, useState } from 'react'
import { call } from './api.js'
import { t, dateLocale } from './i18n.js'

export function RemoteSettings({ run, Section, Row }) {
  const [state, setState] = useState(null), [busy, setBusy] = useState(false)
  const [host, setHost] = useState('127.0.0.1'), [port, setPort] = useState('44237'), [name, setName] = useState('')
  const [offer, setOffer] = useState(null), [copied, setCopied] = useState(false)
  const refresh = () => call('remote-state').then(setState)
  useEffect(() => {
    const abort = new AbortController()
    void run(call('remote-state', {}, abort.signal).then(setState).catch(error => { if (error.name !== 'AbortError') throw error }))
    return () => abort.abort()
  }, [])
  const perform = async operation => {
    if (busy) return
    setBusy(true)
    try { await run(Promise.resolve().then(operation).then(refresh)) }
    finally { setBusy(false) }
  }
  const connect = () => perform(() => call('remote-start', { host, port: Number(port) }))
  const stop = () => perform(async () => { await call('remote-stop'); setOffer(null) })
  const create = () => perform(async () => {
    const value = await call('remote-create-device', { name })
    setOffer({ endpoint: value.endpoint, publicKeyB64: value.publicKeyB64, deviceId: value.deviceId, token: value.token })
    setCopied(false); setName('')
  })
  const revoke = deviceId => perform(async () => {
    await call('remote-revoke-device', { deviceId })
    if (offer?.deviceId === deviceId) setOffer(null)
  })
  const copy = () => run(Promise.resolve().then(async () => {
    if (!navigator.clipboard?.writeText) throw new Error(t('Copy is unavailable. Select the connection credentials below.'))
    await navigator.clipboard.writeText(JSON.stringify(offer))
    setCopied(true)
  }))
  return h('div', { 'data-remote-settings': '' },
    h(Section, { title: t('Remote connections') },
      h(Row, { label: t('Allow trusted devices'), hint: t('A device holding connection credentials can use this Bot team. Only share them with devices you trust.') },
        h('button', { type: 'button', className: 'bt-soft', disabled: busy || !state, onClick: state?.running ? stop : connect }, t(state?.running ? 'Stop remote connection' : 'Start remote connection'))),
      h(Row, { label: t('Listen address'), hint: t('Choose a LAN address for another device. Loopback is only reachable locally or through a tunnel.') },
        h('select', { className: 'bt-select', 'aria-label': t('Listen address'), value: host, disabled: busy || state?.running, onChange: event => setHost(event.target.value) },
          (state?.addresses ?? ['127.0.0.1']).map(address => h('option', { key: address, value: address }, address))),
        h('input', { className: 'bt-input bt-set-number', type: 'number', min: 0, max: 65535, 'aria-label': t('Remote port'), value: port, disabled: busy || state?.running, onChange: event => setPort(event.target.value) })),
      h(Row, { label: state?.running ? `${state.address.address}:${state.address.port}` : t('Remote connection is off'), hint: t('Remote connections start off after restart. Device authorizations last 30 days unless revoked.') },
        h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: () => perform(() => {}) }, t('Refresh')))),
    h(Section, { title: t('Paired devices') },
      h(Row, { label: t('New device') },
        h('input', { className: 'bt-input', 'aria-label': t('Device name'), value: name, maxLength: 80, disabled: busy, onChange: event => setName(event.target.value) }),
        h('button', { type: 'button', className: 'bt-soft', disabled: busy || !state?.running || !name.trim(), onClick: create }, t('Create connection credentials'))),
      (state?.devices ?? []).map(device => h(Row, { key: device.id, label: device.name, hint: t('Expires {date}', { date: new Date(device.expiresAt).toLocaleString(dateLocale()) }) },
        h('button', { type: 'button', className: 'bt-soft', disabled: busy, onClick: () => revoke(device.id) }, t('Revoke'))))),
    offer && h(Section, { title: t('Connection credentials') },
      h(Row, { label: t('Shown only this time. Save them on the device you are connecting.') },
        h('button', { type: 'button', className: 'bt-soft', onClick: copy }, t(copied ? 'Copied' : 'Copy'))),
      h('textarea', { className: 'bt-input', 'aria-label': t('Connection credentials'), readOnly: true, rows: 6, value: JSON.stringify(offer, null, 2) })))
}
