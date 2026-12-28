import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const productRoot = fileURLToPath(new URL('..', import.meta.url))

// SDK integration tests may use a separately installed DSH SDK. The location is
// explicit so this suite never discovers a neighboring product checkout.
const harness = process.env.DSH_HARNESS
if (harness && !isAbsolute(harness)) throw new Error('DSH_HARNESS must be an absolute DSH SDK installation root')
const manifest = harness ? join(resolve(harness), 'package.json') : join(productRoot, 'package.json')
if (!existsSync(manifest)) throw new Error(`DSH SDK installation package.json was not found: ${manifest}`)
export const desktopRequire = createRequire(manifest)

// DSH 0.3 exposes SlotCore from the browser registration rather than its empty Host entry.
export function nativeSlotCore() {
  const name = '@deepseek-ai/dsh-client-ui-slots'
  const host = desktopRequire(name)
  if (host.SlotCore) return host.SlotCore
  let core
  const load = ({ id, factory }) => {
    if (id === name) core = factory(desktopRequire).SlotCore
  }
  new Function('window', readFileSync(desktopRequire.resolve(name + '/client'), 'utf8'))({ __ModuleLoader__: { load } })
  if (!core) throw new Error('Native Client did not expose SlotCore')
  return core
}

export const chromiumLaunchOptions = chromium => ({
  headless: true,
  ...(process.env.SEAL_TEST_CHROMIUM ? { executablePath: process.env.SEAL_TEST_CHROMIUM }
    : existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }),
})
