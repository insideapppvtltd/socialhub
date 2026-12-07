import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)

const bundle = buildSync({
  entryPoints: [resolve('src/main/account-manager.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['electron', 'electron-store']
})

function runWithBackingData(initialData) {
  const backing = new Map(Object.entries(structuredClone(initialData)))
  class MockStore {
    constructor(opts) {
      for (const [k, v] of Object.entries(opts?.defaults || {})) {
        if (!backing.has(k)) backing.set(k, structuredClone(v))
      }
    }
    get(key) {
      return backing.get(key)
    }
    set(key, val) {
      backing.set(key, structuredClone(val))
    }
  }
  const mod = { exports: {} }
  const req = (id) => {
    if (id === 'electron-store') return MockStore
    if (id === 'electron') return { app: { getPath: () => 'C:\\temp' } }
    return require(id)
  }
  const fn = new Function('exports', 'require', 'module', bundle.outputFiles[0].text)
  fn(mod.exports, req, mod)
  return { AccountManager: mod.exports.AccountManager, backing }
}

// 1. Existing user with saved launchAtStartup: false gets migrated once to ON
const existingUserBacking = {
  preferences: {
    doNotDisturb: false,
    minimizeToTray: true,
    launchAtStartup: false,
    theme: 'dark',
    accountSortBy: 'name'
  }
}
const run1 = runWithBackingData(existingUserBacking)
const mgr1 = new run1.AccountManager()
assert.equal(mgr1.preferences().launchAtStartup, true, 'Existing user must migrate once to launchAtStartup: true')
assert.equal(mgr1.preferences().theme, 'dark', 'Existing theme must be preserved during migration')
assert.equal(run1.backing.get('preferencesMigrationVersion'), 2)

// 2. User manually toggles OFF -> persists across restarts
mgr1.updatePreferences({ launchAtStartup: false })
assert.equal(mgr1.preferences().launchAtStartup, false)

const restartedOff = runWithBackingData(Object.fromEntries(run1.backing.entries()))
const mgr2 = new restartedOff.AccountManager()
assert.equal(mgr2.preferences().launchAtStartup, false, 'Manual OFF must persist across restarts')

// 3. User manually toggles ON -> persists across restarts
mgr2.updatePreferences({ launchAtStartup: true })
const restartedOn = runWithBackingData(Object.fromEntries(restartedOff.backing.entries()))
const mgr3 = new restartedOn.AccountManager()
assert.equal(mgr3.preferences().launchAtStartup, true, 'Manual ON must persist across restarts')

// 4. Brand-new user -> ON by default
const freshRun = runWithBackingData({})
const freshMgr = new freshRun.AccountManager()
assert.equal(freshMgr.preferences().launchAtStartup, true, 'New user must default to launchAtStartup: true')

console.log('ALL LAUNCH AT STARTUP MIGRATION & PERSISTENCE TESTS PASSED (MOCKED)')
