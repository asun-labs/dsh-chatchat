import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import { hostname } from 'node:os'
import { mkdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { homeLock } from '../core/home-lock.js'

export function serviceDescriptor(options) {
  const descriptor = {}
  for (const key of ['profileDirectory', 'installationAnchor', 'dshHome', 'teamHome']) {
    if (typeof options?.[key] !== 'string' || !isAbsolute(options[key]) || options[key].includes('\0')) throw new Error(`An absolute ${key} is required`)
    descriptor[key] = resolve(options[key])
  }
  descriptor.adapterVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
  descriptor.coreArtifact = JSON.parse(readFileSync(new URL('../../chatchat.lock.json', import.meta.url), 'utf8')).sha256
  return { ...descriptor, identity: createHash('sha256').update(JSON.stringify(descriptor)).digest('hex') }
}

// DSH owns its full native composition; Core owns only the service lifetime and connection.
export async function openDSHTeamHost(options) {
  const descriptor = serviceDescriptor(options)
  if (resolve(process.env.DSH_HOME ?? '') !== descriptor.dshHome) throw new Error('The team Host must start with its explicit DSH_HOME')
  mkdirSync(descriptor.teamHome, { recursive: true })
  // shortcut: requires a stopped embedded Host; drain and transfer ownership before offering concurrent mode switching.
  const probe = homeLock(join(descriptor.teamHome, 'state.lock'))
  try { if (probe.claim() !== undefined) throw new Error('Stop the current team Host before starting a service') }
  finally { probe.release() }
  const hostRequire = createRequire(descriptor.installationAnchor)
  const load = name => import(pathToFileURL(hostRequire.resolve(name)).href)
  const { loadProfileDirectory } = await load('@deepseek-ai/dsh-app-boot')
  const { runProfile } = await load('@deepseek-ai/dsh/profile-boot')
  const { createLaunchEnvironmentSnapshot } = await load('@deepseek-ai/dsh-launch-environment')
  const profile = loadProfileDirectory('chatchat', descriptor.profileDirectory, descriptor.installationAnchor)
  if (!profile.layers.some(layer => layer.packageName === 'dsh-chatchat')) throw new Error('The service profile must include dsh-chatchat')
  const { ctx } = await runProfile({
    profile: profile.name,
    resolvedProfile: { profile, installAnchor: descriptor.installationAnchor },
    patchFiles: [],
    args: ['--host', '127.0.0.1', '--port', '0', '--no-open'],
    environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]),
  })
  try {
    const connection = ctx.get('connection'), web = ctx.get('webApp')
    if (!connection || !web) throw new Error('The team profile must provide the native Web client and connection')
    const url = web.getAdvertisedUrl()
    const origin = ctx.get('webServer')?.getOrigin()
    if (!origin || new URL(origin).hostname !== '127.0.0.1' || new URL(url).origin !== new URL(origin).origin) throw new Error('The local team profile must use and advertise its loopback listener')
    const response = await connection.createSharedFetchHandler('/api').fetch(new Request(new URL('api/bot', url), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'runtime-status', payload: {} }),
    }), connection.browserPeer)
    const result = await response.json()
    if (!result.ok || result.value?.readOnly !== null) throw new Error('The team service did not acquire writable native team state')
    const owner = JSON.parse(readFileSync(join(descriptor.teamHome, 'state.lock'), 'utf8'))
    if (owner.pid !== process.pid || owner.host !== hostname()) throw new Error('The service profile mounted a different team home')
    const handover = ctx.get('chatchatHandover')
    if (!handover) throw new Error('The native team profile must provide handover admission')
    let closing
    const close = () => (closing ??= ctx.fiber.dispose())
    return {
      status: () => ({ profile: profile.name, teamHome: descriptor.teamHome, handover: handover.status() }),
      connection: () => {
        if (['closing', 'closed', 'failed'].includes(handover.status().phase)) throw new Error('The native team Host is closing')
        return { url: connection.authenticatedUrl(url) }
      },
      drain: () => handover.begin(),
      resume: id => handover.resume(id),
      handover: id => handover.finish(id, close),
      close,
    }
  } catch (error) { await ctx.fiber.dispose(); throw error }
}
