import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)

// 1. Runtime test of firebase.ts Remote Config migration, 24h cache, and sanitization
const fbBundle = buildSync({
  entryPoints: [resolve('src/renderer/firebase.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  define: {
    'import.meta.env': JSON.stringify({ DEV: false })
  },
  external: ['firebase/app', 'firebase/auth', 'firebase/firestore', 'firebase/remote-config']
})

function loadFirebaseModule({ fetchedValues, initialStorage = {} }) {
  const storageMap = new Map(Object.entries(initialStorage))
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k)
  }

  let fetchCount = 0
  const observedIntervalsDuringFetch = []
  const mockRc = {
    defaultConfig: {},
    settings: { minimumFetchIntervalMillis: 43200000 }
  }

  const mod = { exports: {} }
  const req = (id) => {
    if (id === 'firebase/app') {
      return {
        getApp: () => ({ name: '[DEFAULT]' }),
        getApps: () => [{ name: '[DEFAULT]' }],
        initializeApp: () => ({ name: '[DEFAULT]' })
      }
    }
    if (id === 'firebase/auth') {
      return {
        GoogleAuthProvider: { credential: () => ({}) },
        getAuth: () => ({}),
        signInAnonymously: async () => ({}),
        signInWithCredential: async () => ({}),
        signOut: async () => {}
      }
    }
    if (id === 'firebase/firestore') {
      return { initializeFirestore: () => ({}) }
    }
    if (id === 'firebase/remote-config') {
      return {
        getRemoteConfig: () => mockRc,
        fetchAndActivate: async (rc) => {
          fetchCount += 1
          observedIntervalsDuringFetch.push(rc.settings.minimumFetchIntervalMillis)
          return true
        },
        getNumber: (_rc, key) => Number(fetchedValues[key] ?? 1),
        getString: (_rc, key) => String(fetchedValues[key] ?? '')
      }
    }
    return require(id)
  }

  new Function('exports', 'require', 'module', fbBundle.outputFiles[0].text)(mod.exports, req, mod)
  return {
    fb: mod.exports,
    storageMap,
    mockRc,
    getFetchCount: () => fetchCount,
    observedIntervalsDuringFetch
  }
}

// Scenario A: Existing installation with legacy v2 cache missing rc_str_youtube_help
const runA = loadFirebaseModule({
  fetchedValues: {
    rc_int_latest_version: 1,
    rc_str_link_feedback: 'https://www.google.com',
    rc_str_link_pp: 'https://www.google.com',
    rc_str_link_rating: 'https://www.google.com',
    rc_str_link_tnc: 'https://www.google.com',
    rc_str_link_web: 'https://www.google.com',
    rc_str_youtube_help: 'https://www.youtube.com'
  },
  initialStorage: {
    'socialhub:remote-config-cache:v2': JSON.stringify({
      fetchedAt: Date.now(),
      values: { rc_int_latest_version: 1, rc_str_link_web: 'https://www.google.com' }
    })
  }
})

const valuesA1 = await runA.fb.fetchAppRemoteConfig()
assert.equal(valuesA1.rc_str_youtube_help, 'https://www.youtube.com/', 'Legacy v2 cache must migrate and fetch published rc_str_youtube_help')
assert.equal(runA.getFetchCount(), 1, 'Migration must perform exactly 1 fetch')
assert.equal(runA.observedIntervalsDuringFetch[0], 0, 'One-time migration must bypass stale SDK interval')
assert.equal(runA.mockRc.settings.minimumFetchIntervalMillis, 24 * 60 * 60 * 1000, '24h fetch interval must be restored after migration')
assert.equal(runA.storageMap.has('socialhub:remote-config-cache:v2'), false, 'Legacy v2 cache key must be removed')
assert.equal(runA.storageMap.has('socialhub:remote-config-cache:v3'), true, 'v3 cache key must be written')

// Second call must hit 24h cache without network fetch
const valuesA2 = await runA.fb.fetchAppRemoteConfig()
assert.equal(valuesA2.rc_str_youtube_help, 'https://www.youtube.com/')
assert.equal(runA.getFetchCount(), 1, 'Subsequent call within 24h must not perform another network fetch')

// Scenario B: Invalid or empty rc_str_youtube_help resolves to '' safely
const runB = loadFirebaseModule({
  fetchedValues: { rc_str_youtube_help: 'javascript:alert(1)' }
})
const valuesB = await runB.fb.fetchAppRemoteConfig()
assert.equal(valuesB.rc_str_youtube_help, '', 'Invalid protocol must sanitize to empty string')

// 2. Runtime render test of OverlayApp Profile menu with rc_str_youtube_help
const overlayBundle = buildSync({
  entryPoints: [resolve('src/renderer/OverlayApp.tsx')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  define: {
    'import.meta.env': JSON.stringify({ DEV: false })
  },
  external: ['react', 'react-dom', 'react/jsx-runtime', 'lucide-react', 'firebase/app', 'firebase/auth', 'firebase/firestore', 'firebase/remote-config']
})

function renderProfileOverlayWithRc(rcValues) {
  globalThis.window = {
    socialHub: {
      getState: async () => ({
        workspaces: [],
        activeWorkspaceId: null,
        accounts: [],
        activeAccountId: null,
        preferences: { doNotDisturb: false, minimizeToTray: true, launchAtStartup: true, theme: 'system', accountSortBy: 'name' },
        globalDefaultPermissions: {}
      }),
      onState: () => () => {},
      openExternalUrl: async () => true
    }
  }
  let stateCall = 0
  const fakeReact = {
    ...React,
    useState: (init) => {
      stateCall += 1
      const val = typeof init === 'function' ? init() : init
      if (stateCall === 1) return ['profile', () => {}] // panel
      if (val && typeof val === 'object' && 'rc_str_youtube_help' in val) return [rcValues, () => {}] // remoteConfig
      return [val, () => {}]
    }
  }
  const mod = { exports: {} }
  const req = (id) => {
    if (id === 'react') return fakeReact
    if (id === 'react/jsx-runtime') return require('react/jsx-runtime')
    if (id === 'lucide-react') {
      return new Proxy({}, { get: () => () => null })
    }
    if (id === 'firebase/app') return { getApp: () => ({}), getApps: () => [{}], initializeApp: () => ({}) }
    if (id === 'firebase/auth') return { GoogleAuthProvider: { credential: () => ({}) }, getAuth: () => ({}), onAuthStateChanged: () => () => {}, signInAnonymously: async () => ({}), signInWithCredential: async () => ({}), signOut: async () => {} }
    if (id === 'firebase/firestore') return { initializeFirestore: () => ({}), doc: () => ({}), getDoc: async () => ({ exists: () => false }) }
    if (id === 'firebase/remote-config') return { getRemoteConfig: () => ({ defaultConfig: {}, settings: {} }), fetchAndActivate: async () => true, getNumber: () => 1, getString: () => '' }
    return require(id)
  }
  new Function('exports', 'require', 'module', overlayBundle.outputFiles[0].text)(mod.exports, req, mod)
  const OverlayApp = mod.exports.default
  return renderToStaticMarkup(fakeReact.createElement(OverlayApp))
}

const htmlWithYoutube = renderProfileOverlayWithRc({ ...valuesA1 })
assert.ok(htmlWithYoutube.includes('Website'), 'Rendered Profile menu must include Website')
assert.ok(htmlWithYoutube.includes('YouTube Tutorial'), 'Rendered Profile menu must include YouTube Tutorial when rc_str_youtube_help is valid')
assert.ok(
  htmlWithYoutube.indexOf('Website') < htmlWithYoutube.indexOf('YouTube Tutorial') &&
    htmlWithYoutube.indexOf('YouTube Tutorial') < htmlWithYoutube.indexOf('Appearance'),
  'YouTube Tutorial must appear directly after Website and before Appearance'
)

const htmlWithoutYoutube = renderProfileOverlayWithRc({ ...valuesB })
assert.ok(htmlWithoutYoutube.includes('Website'))
assert.equal(htmlWithoutYoutube.includes('YouTube Tutorial'), false, 'YouTube Tutorial must be hidden when rc_str_youtube_help is empty/invalid')

// 3. Static checks for App.tsx, ipc.ts, preload/index.ts
const overlaySrc = readFileSync(resolve('src/renderer/OverlayApp.tsx'), 'utf8')
const appSrc = readFileSync(resolve('src/renderer/App.tsx'), 'utf8')
const ipcSrc = readFileSync(resolve('src/main/ipc.ts'), 'utf8')
const preloadSrc = readFileSync(resolve('src/preload/index.ts'), 'utf8')
assert.match(preloadSrc, /openExternalUrl:\s*\(url\)\s*=>\s*ipcRenderer\.invoke\('hub:open-external-url',\s*url\)/)
assert.match(ipcSrc, /ipcMain\.handle\('hub:open-external-url'/)
assert.match(overlaySrc, /openProfileLink\(remoteConfig\.rc_str_youtube_help\)/)
assert.match(appSrc, /openExternalUrl\?\.\(remoteConfig\.rc_str_youtube_help\)/)

console.log('ALL FIREBASE REMOTE CONFIG & YOUTUBE TUTORIAL END-TO-END TESTS PASSED (MOCKED)')
