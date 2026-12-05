import { serveTeamRuntime } from '../core/runtime/team.js'
import { openDSHTeamHost, serviceDescriptor } from './profile.js'

const [home, json] = process.argv.slice(2)
try {
  const descriptor = serviceDescriptor(JSON.parse(json))
  process.env.DSH_HOME = descriptor.dshHome
  const runtime = await serveTeamRuntime({ home, identity: descriptor.identity, openHost: () => openDSHTeamHost(descriptor) })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void runtime.close() })
} catch (error) { console.error(error); process.exitCode = 1 }
