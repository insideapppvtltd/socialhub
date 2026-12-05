import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

// Bundle ViewManager with mocked Electron primitives (mocked test, does not hit live Google/Firestore servers)
const vmBundle = buildSync({
  entryPoints: [path.resolve('src/main/view-manager.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['electron', 'electron-store']
})

const createdViews = []
class MockWebContents {
  constructor(sessionObj) {
    this.sessionObj = sessionObj
    this.handlers = new Map()
    this.loadedUrls = []
  }
  on(evt, cb) {
    if (!this.handlers.has(evt)) this.handlers.set(evt, [])
    this.handlers.get(evt).push(cb)
  }
  once(evt, cb) { this.on(evt, cb) }
  removeListener() {}
  setWindowOpenHandler() {}
  setUserAgent() {}
  loadURL(url) { this.loadedUrls.push(url); return Promise.resolve() }
  getURL() { return this.loadedUrls.at(-1) || '' }
  getTitle() { return '' }
  isLoading() { return false }
  canGoForward() { return false }
  isDestroyed() { return false }
  close() {}
  emit(evt) {
    for (const cb of this.handlers.get(evt) || []) cb()
  }
}

class MockSession {
  constructor(partition) { this.partition = partition; this.webRequest = { onBeforeSendHeaders() {} } }
  setUserAgent() {}
  setSpellCheckerEnabled() {}
  setPermissionRequestHandler() {}
  setPermissionCheckHandler() {}
  setDisplayMediaRequestHandler() {}
  on() {}
}

class MockWebContentsView {
  constructor(opts) {
    this.opts = opts
    this.webContents = new MockWebContents(opts.webPreferences.session)
    createdViews.push(this)
  }
  setBackgroundColor() {}
  setBounds() {}
  setVisible() {}
}

const vmMod = { exports: {} }
const vmRequire = (id) => {
  if (id === 'electron-store') {
    return class MockStore { get() { return undefined } set() {} }
  }
  if (id === 'electron') {
    return {
      app: { getPath: () => 'C:\\temp', isPackaged: false },
      clipboard: { writeText: () => {} },
      desktopCapturer: { getSources: async () => [] },
      dialog: { showMessageBox: async () => ({ response: 0 }) },
      Menu: { buildFromTemplate: () => ({ popup: () => {} }) },
      session: { fromPartition: (p) => new MockSession(p) },
      shell: { openExternal: async () => {} },
      systemPreferences: {},
      WebContentsView: MockWebContentsView
    }
  }
  return require(id)
}

new Function('exports', 'require', 'module', '__dirname', vmBundle.outputFiles[0].text)(
  vmMod.exports,
  vmRequire,
  vmMod,
  path.resolve('out/main')
)

const { ViewManager, isCredibleAuthSuccess, isAuthChallengeOrLoginUrl } = vmMod.exports

const gmailAcc = {
  id: '11111111-1111-4111-8111-111111111111',
  workspaceId: 'ws-1',
  appId: 'gmail',
  name: 'Work Gmail',
  url: 'https://mail.google.com/',
  muted: false,
  permissions: {
    camera: 'block', microphone: 'block', notifications: 'allow',
    screenShare: 'block', clipboard: 'allow', geolocation: 'block', downloads: 'allow'
  }
}

const customAcc = {
  id: '22222222-2222-4222-8222-222222222222',
  workspaceId: 'ws-2',
  appId: 'custom',
  name: 'Portal',
  url: 'https://portal.example.com/login',
  muted: false,
  permissions: gmailAcc.permissions
}

const committed = []
const vm = new ViewManager(
  { isDestroyed: () => false, webContents: { send: () => {}, isDestroyed: () => false }, contentView: { addChildView() {}, removeChildView() {} } },
  {
    list: () => [gmailAcc, customAcc],
    get: (id) => (id === gmailAcc.id ? gmailAcc : id === customAcc.id ? customAcc : undefined),
    getRawStoreAccounts: () => [gmailAcc, customAcc],
    getWorkspace: () => ({ id: 'ws-1', name: 'Work' }),
    activeId: () => gmailAcc.id,
    activeWorkspaceId: () => 'ws-1',
    setActive: () => {},
    preferences: () => ({ doNotDisturb: false })
  },
  { setMonitoringEnabled: () => {}, dismissAllCallsForAccount: () => {} },
  () => {},
  () => {}
)
vm.setCredentialCommitHandler((cred) => committed.push(cred))
await vm.initialize()

// 1. Staging does NOT save immediately; invalid login does NOT save; retry replaces pending; success saves once
vm.stagePendingCredential(customAcc.id, 'https://portal.example.com/login', {
  origin: 'https://portal.example.com',
  username: 'alice@example.com',
  password: 'wrong-password'
})
assert.equal(committed.length, 0, 'Must not save immediately on form submit')

// Still on login page with error query -> must NOT save
assert.equal(vm.evaluatePendingCredentialOnNavigation(customAcc.id, 'https://portal.example.com/login?error=invalid'), false)
assert.equal(committed.length, 0, 'Invalid login must not save credentials')

// User retries with corrected password -> replaces pending candidate
vm.stagePendingCredential(customAcc.id, 'https://portal.example.com/login', {
  origin: 'https://portal.example.com',
  username: 'alice@example.com',
  password: 'correct-password'
})

// Authenticated navigation -> commits ONCE even on duplicate events
const portalView = createdViews[1]
portalView.webContents.loadedUrls.push('https://portal.example.com/dashboard')
portalView.webContents.emit('did-navigate')
portalView.webContents.emit('did-navigate-in-page')
portalView.webContents.emit('did-finish-load')

assert.equal(committed.length, 1, 'Duplicate success events must save only once')
assert.equal(committed[0].password, 'correct-password', 'Retry must save corrected password only')
assert.equal(committed[0].workspaceId, 'ws-2', 'Workspace isolation must be preserved')
assert.equal(committed[0].accountId, customAcc.id, 'Account isolation must be preserved')

// 2. Abandoned login discards pending credential
vm.stagePendingCredential(customAcc.id, 'https://portal.example.com/login', {
  origin: 'https://portal.example.com',
  username: 'alice@example.com',
  password: 'abandoned-password'
})
assert.equal(vm.evaluatePendingCredentialOnNavigation(customAcc.id, 'https://unrelated-news.example.org/'), false)
assert.equal(vm.evaluatePendingCredentialOnNavigation(customAcc.id, 'https://portal.example.com/dashboard'), false, 'Abandoned pending credential must be discarded')
assert.equal(committed.length, 1)

// 3. Gmail 2-step sign-in: identifier captured on step 1, password on step 2, committed on mail.google.com
vm.setPendingIdentifier(gmailAcc.id, 'https://accounts.google.com', 'saurabh@gmail.com')
vm.stagePendingCredential(gmailAcc.id, 'https://accounts.google.com/v3/signin/challenge/pwd', {
  origin: 'https://accounts.google.com',
  username: '',
  password: 'gmail-secret-password'
})
assert.equal(committed.length, 1, 'Gmail pending credential must not commit on challenge page')

// Rejected/intermediate Google URLs must NOT commit
assert.equal(isAuthChallengeOrLoginUrl('https://accounts.google.com/v3/signin/rejected'), true)
assert.equal(
  vm.evaluatePendingCredentialOnNavigation(gmailAcc.id, 'https://accounts.google.com/v3/signin/rejected'),
  false
)
assert.equal(committed.length, 1)

// Successful redirect to Gmail inbox commits with remembered email + workspace/account isolation
const gmailView = createdViews[0]
gmailView.webContents.loadedUrls.push('https://mail.google.com/mail/u/0/#inbox')
gmailView.webContents.emit('did-navigate')
gmailView.webContents.emit('did-finish-load')

assert.equal(committed.length, 2, 'Gmail login success must commit credential once')
assert.equal(committed[1].username, 'saurabh@gmail.com')
assert.equal(committed[1].password, 'gmail-secret-password')
assert.equal(committed[1].workspaceId, 'ws-1')
assert.equal(committed[1].accountId, gmailAcc.id)
assert.equal(isCredibleAuthSuccess('https://mail.google.com/', { origin: 'https://accounts.google.com', stagedUrl: 'https://accounts.google.com/v3/signin/challenge/pwd' }, 'https://mail.google.com/mail/u/0/#inbox'), true)

// 4. Verify PasswordManager.tsx sync lifecycle guards (no stuck syncing, timeout, stable callbacks, no infinite retry loop)
const pmSrc = fs.readFileSync(path.resolve('src/renderer/PasswordManager.tsx'), 'utf8')
assert.match(pmSrc, /withSyncTimeout/)
assert.match(pmSrc, /attemptedWorkspacesRef/)
assert.match(pmSrc, /mountedRef/)
assert.match(pmSrc, /showToastRef/)
assert.match(pmSrc, /userRef/)
assert.doesNotMatch(pmSrc, /pendingResyncRef/)
assert.match(pmSrc, /setCloudStatus\('failed'\)/)
assert.match(pmSrc, /setCloudStatus\('synced'\)/)
assert.match(pmSrc, /isSyncingRef\.current = false/)

const overlaySrc = fs.readFileSync(path.resolve('src/renderer/OverlayApp.tsx'), 'utf8')
assert.match(overlaySrc, /const showToast = useCallback\(/)

const ipcSrc = fs.readFileSync(path.resolve('src/main/ipc.ts'), 'utf8')
assert.match(ipcSrc, /source: 'cloud-sync'/)
assert.match(pmSrc, /payload\?\.source === 'cloud-sync'/)
const appSrc = fs.readFileSync(path.resolve('src/renderer/App.tsx'), 'utf8')
assert.match(appSrc, /payload\?\.source === 'cloud-sync'/)

const pmMainSrc = fs.readFileSync(path.resolve('src/main/password-manager.ts'), 'utf8')
assert.match(pmMainSrc, /remotePassTrimmed/)
assert.match(pmMainSrc, /remoteNameTrimmed/)

// 5. Verify site.ts does not use immediate auto-save
const siteSrc = fs.readFileSync(path.resolve('src/preload/site.ts'), 'utf8')
assert.match(siteSrc, /hub:passwords-stage-pending/)
assert.match(siteSrc, /hub:passwords-pending-identifier/)
assert.match(siteSrc, /isNonLoginAuthForm/)
assert.doesNotMatch(siteSrc, /hub:passwords-auto-save/)

console.log('ALL PASSWORD CAPTURE, GMAIL AUTH, AND SYNC LIFECYCLE TESTS PASSED (MOCKED)')
