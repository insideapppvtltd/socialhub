import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const firebaseSrc = readFileSync(resolve('src/renderer/firebase.ts'), 'utf8')
const overlaySrc = readFileSync(resolve('src/renderer/OverlayApp.tsx'), 'utf8')
const appSrc = readFileSync(resolve('src/renderer/App.tsx'), 'utf8')
const ipcSrc = readFileSync(resolve('src/main/ipc.ts'), 'utf8')
const preloadSrc = readFileSync(resolve('src/preload/index.ts'), 'utf8')

// 1. Verify exact Remote Config parameter keys and defaults
assert.match(firebaseSrc, /rc_int_latest_version:\s*1/)
assert.match(firebaseSrc, /rc_str_link_feedback:\s*'https:\/\/www\.google\.com'/)
assert.match(firebaseSrc, /rc_str_link_pp:\s*'https:\/\/www\.google\.com'/)
assert.match(firebaseSrc, /rc_str_link_rating:\s*'https:\/\/www\.google\.com'/)
assert.match(firebaseSrc, /rc_str_link_tnc:\s*'https:\/\/www\.google\.com'/)
assert.match(firebaseSrc, /rc_str_link_web:\s*'https:\/\/www\.google\.com'/)

// 2. Verify single Firebase app initialization reuse + 24h fetch interval + deduplication + fallback handling
assert.match(firebaseSrc, /function getOrInitFirebaseApp\(\)/)
assert.match(firebaseSrc, /getRemoteConfig\(getOrInitFirebaseApp\(\)\)/)
assert.match(firebaseSrc, /REMOTE_CONFIG_MIN_FETCH_INTERVAL_MS\s*=\s*24 \* 60 \* 60 \* 1000/)
assert.match(firebaseSrc, /rc\.settings\.minimumFetchIntervalMillis\s*=\s*REMOTE_CONFIG_MIN_FETCH_INTERVAL_MS/)
assert.doesNotMatch(firebaseSrc, /60_000|3_600_000/)
assert.match(firebaseSrc, /cachedRemoteConfigValues/)
assert.match(firebaseSrc, /remoteConfigFetchPromise/)
assert.match(firebaseSrc, /readCachedRemoteConfigFromStorage/)
assert.match(firebaseSrc, /fetchAndActivate\(rc\)/)
assert.match(firebaseSrc, /return getRemoteConfigDefaults\(\)/)
assert.match(firebaseSrc, /parsed\.protocol === 'https:' \|\| parsed\.protocol === 'http:'/)
assert.match(appSrc, /if \(!window\.socialHub\.openFloatingOverlay\)/)

// 3. Verify safe external-link IPC and preload bridge
assert.match(preloadSrc, /openExternalUrl:\s*\(url\)\s*=>\s*ipcRenderer\.invoke\('hub:open-external-url',\s*url\)/)
assert.match(ipcSrc, /ipcMain\.handle\('hub:open-external-url'/)
assert.match(ipcSrc, /await shell\.openExternal\(parsed\.toString\(\)\)/)
assert.match(ipcSrc, /parsed\.protocol !== 'https:' && parsed\.protocol !== 'http:'/)

// 4. Verify Profile UI options and parameter mapping in OverlayApp.tsx and App.tsx
for (const [label, key] of [
  ['Feedback', 'rc_str_link_feedback'],
  ['Privacy Policy', 'rc_str_link_pp'],
  ['Rate App', 'rc_str_link_rating'],
  ['Terms &amp; Conditions', 'rc_str_link_tnc'],
  ['Website', 'rc_str_link_web']
]) {
  assert.ok(overlaySrc.includes(label), `OverlayApp.tsx missing ${label}`)
  assert.ok(overlaySrc.includes(key), `OverlayApp.tsx missing ${key}`)
  assert.ok(appSrc.includes(label), `App.tsx missing ${label}`)
  assert.ok(appSrc.includes(key), `App.tsx missing ${key}`)
}

assert.match(overlaySrc, /data-latest-version=\{remoteConfig\.rc_int_latest_version\}/)
assert.match(appSrc, /data-latest-version=\{remoteConfig\.rc_int_latest_version\}/)
assert.match(overlaySrc, /window\.socialHub\.openExternalUrl\?\.\(url\)/)

// 5. Verify final Profile layout ordering, no ExternalLink icons, no Preferences row
const profileBlock = overlaySrc.slice(overlaySrc.indexOf("panel === 'profile'"))
assert.doesNotMatch(profileBlock, /ExternalLink|Preferences|Close to tray/)
const order = [
  'Logout',
  'Passwords',
  'Do Not Disturb',
  'Launch at startup',
  'Feedback',
  'Privacy Policy',
  'Rate App',
  'Terms &amp; Conditions',
  'Website',
  'Appearance'
]
let lastIdx = -1
for (const label of order) {
  const idx = profileBlock.indexOf(label)
  assert.ok(idx > lastIdx, `Expected "${label}" to appear after previous item in Profile panel`)
  lastIdx = idx
}

console.log('ALL FIREBASE REMOTE CONFIG & PROFILE LINK TESTS PASSED (STATIC/MOCKED)')
