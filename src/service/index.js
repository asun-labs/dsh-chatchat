import { fileURLToPath } from 'node:url'
import { startTeamRuntime, connectTeamRuntime } from '../core/runtime/team.js'
import { serviceDescriptor } from './profile.js'
import { backupTeamService } from './backup.js'

export { backupTeamService, verifyTeamBackup, restoreTeamBackup } from './backup.js'
export { startDesktopTeamService, connectDesktopTeamService, stopDesktopTeamService, createDesktopServiceClient } from './desktop.js'

export function startTeamService(options) {
  const descriptor = serviceDescriptor(options)
  const start = () => startTeamRuntime({
    home: options.runtimeHome,
    identity: descriptor.identity,
    entry: fileURLToPath(new URL('./runner.js', import.meta.url)),
    args: [options.runtimeHome, JSON.stringify(descriptor)],
  })
  if (options.backupDirectory === undefined) return start()
  return (async () => {
    try { return await connectTeamRuntime({ home: options.runtimeHome, identity: descriptor.identity }) }
    catch (error) { if (!['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(error.code)) throw error }
    await backupTeamService(options)
    return start()
  })()
}

export function connectTeamService(options) {
  return connectTeamRuntime({ home: options.runtimeHome, identity: serviceDescriptor(options).identity })
}
