import assert from 'node:assert/strict'
import { installModels } from './core.mjs'

const bots = { main: { id: 'main', name: 'Main' }, worker: { id: 'worker', name: '111', model: 'fixture/special', effort: 'high' } }
const writes = [], restored = [], unblocked = [], handlers = new Map(), live = new Map()
let profile = { provider: 'fixture', model: 'default', reasoningEffort: 'low' }
let credentialPresent = false
const state = { bots, prefs: {} }
const rt = {
  state, botOf: id => bots[id], selfOf: id => id === 'group-worker' ? 'worker' : bots[id]?.id,
  chatOf: id => id, groupSessionsOf: id => id === 'worker' ? ['group-worker'] : [],
  save: async () => {}, readOnly: () => undefined, warn() {},
  missingKeys: async () => new Set(['locked']), unblockBots: reason => unblocked.push(reason),
  isLocalAgentRef: ref => /^local-/.test(ref ?? ''), localAgentModels: async () => [{ id: 'custom' }],
}
const on = event => listener => { handlers.set(event, listener); return () => handlers.delete(event) }
installModels(rt, {
  listProviders: () => ['local-codex-cli', 'locked', 'fixture'].map(id => ({ id })),
  listModels: async provider => provider === 'fixture' ? [{ id: 'default' }, { id: 'special' }] : [{ id: 'default' }],
  resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' } }),
  credentials: () => ({ describe: async () => ({ configured: credentialPresent }), describeRecord: async () => ({ configured: credentialPresent }) }),
  defaultModelService: () => ({ currentSelection: () => profile, saveSelection: async value => { restored.push(value); profile = value } }),
  getAgent: id => live.get(id), listAgents: () => [...live.values()], resolveSession: async () => undefined,
  selectModel: async request => {
    writes.push(request)
    const { sessionId, ...selected } = request
    // This Host fallback mirrors DSH's side effect on the user's profile default.
    profile = selected
    return { selected }
  },
  onAdaptersUpdated: on('adapters'), onCredentialReferenceUpdated: on('credential'),
  onCredentialRecordUpdated: on('record'), onSettingsUpdated: on('settings'),
  onAgentCreated: on('created'), onInboxClaimed: on('claimed'), onPreStep: on('step'),
})
assert.equal(await rt.defaultModel(), 'fixture/default', 'neither a CLI nor a provider without a key may be picked implicitly')
state.prefs.defaultBotModel = 'local-codex-cli/default'
assert.equal(await rt.defaultBotModel(), undefined)
assert.equal(await rt.desiredModel(bots.worker), 'fixture/special')
assert.equal(await rt.resolveModel('local-codex-cli/custom'), 'local-codex-cli/custom')
assert.equal(await rt.desiredEffort(bots.worker, bots.worker.model), 'high')
assert.equal(await rt.desiredEffort({ effort: 'unknown' }, bots.worker.model), undefined)
const original = { ...profile }
await rt.applyModel(bots.worker)
assert.deepEqual(writes.map(request => [request.sessionId, request.model, request.reasoningEffort]), [['worker', 'special', 'high'], ['group-worker', 'special', 'high']])
assert.deepEqual(profile, original, 'a Bot selection must not overwrite the user profile default')
assert.equal(restored.length, 2)
assert.equal(bots.worker.appliedModel, 'fixture/special')
assert.equal(bots.worker.appliedEffort, 'high')
assert.equal(await rt.desiredModel(bots.main), 'fixture/default', 'the worker pin must not change Main or other Bots')

let selected = { provider: 'fixture', model: 'default' }
const agent = { id: 'worker', model: { current: () => selected, select: value => { selected = value } } }
live.set('worker', agent)
handlers.get('claimed')({ agent })
assert.deepEqual(selected, { provider: 'fixture', model: 'special', reasoningEffort: 'high' })
assert.deepEqual(profile, original)
let stepped = 0
const next = async () => { stepped += 1; return 'entered' }
assert.equal(await handlers.get('step')({ agent, modelSelection: { provider: 'fixture', model: 'special' } }, next), 'entered')
await assert.rejects(handlers.get('step')({ agent, modelSelection: { provider: 'fixture', model: 'default' } }, next), /Bot model changed/)
assert.equal(stepped, 1)
unblocked.length = 0
await handlers.get('credential')('fixture')
assert(!unblocked.some(reason => reason.ref === 'fixture'), 'sign-out is not a repair of missing credentials')
credentialPresent = true
await handlers.get('credential')('fixture')
assert(unblocked.some(reason => reason.ref === 'fixture'))
unblocked.length = 0
await handlers.get('record')('another-oauth-record')
assert(!unblocked.some(reason => reason.signedIn))
await handlers.get('record')('deepseek-account-platform/default')
assert(unblocked.some(reason => reason.signedIn))
