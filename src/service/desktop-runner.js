import { serveDesktopTeamService } from './desktop.js'

try {
  const [runtimeHome, descriptor] = process.argv.slice(2)
  const options = { ...JSON.parse(descriptor), runtimeHome }
  process.env.DSH_HOME = options.dshHome
  const runtime = await serveDesktopTeamService(options)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void runtime.close() })
} catch (error) { console.error(error); process.exitCode = 1 }
