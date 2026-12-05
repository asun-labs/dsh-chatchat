import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, hostname } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { serviceDescriptor, openDSHTeamHost } from '../src/service/profile.js'

test('team service identity includes the selected native profile, installation and both data homes', () => {
  const root = tmpdir()
  const options = { profileDirectory: join(root, 'profile'), installationAnchor: join(root, 'sdk/package.json'), dshHome: join(root, 'native'), teamHome: join(root, 'team') }
  assert.deepEqual(serviceDescriptor(options), serviceDescriptor({ ...options }))
  for (const key of Object.keys(options)) {
    assert.notEqual(serviceDescriptor({ ...options, [key]: options[key] + '-other' }).identity, serviceDescriptor(options).identity)
    assert.throws(() => serviceDescriptor({ ...options, [key]: 'relative' }), /absolute/)
  }
})

test('a service refuses a live embedded owner before importing or booting a second native composition', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-service-preflight-')), old = process.env.DSH_HOME
  try {
    const teamHome = join(home, 'team')
    mkdirSync(teamHome)
    const marker = JSON.stringify({ pid: process.pid, host: hostname(), token: 'embedded-owner' })
    writeFileSync(join(teamHome, 'state.lock'), marker)
    const state = '{"version":1,"future":{"retained":true}}'
    writeFileSync(join(teamHome, 'state.json'), state)
    process.env.DSH_HOME = home
    await assert.rejects(openDSHTeamHost({ profileDirectory: join(home, 'not-created'), installationAnchor: join(home, 'absent-sdk/package.json'), dshHome: home, teamHome }), /Stop the current team Host/)
    assert.equal(readFileSync(join(teamHome, 'state.lock'), 'utf8'), marker)
    assert.equal(readFileSync(join(teamHome, 'state.json'), 'utf8'), state)
    process.env.DSH_HOME = join(home, 'other')
    await assert.rejects(openDSHTeamHost({ profileDirectory: join(home, 'profile'), installationAnchor: join(home, 'sdk/package.json'), dshHome: home, teamHome }), /explicit DSH_HOME/)
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
    rmSync(home, { recursive: true, force: true })
  }
})
