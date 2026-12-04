import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

// Bundle ViewManager with mocked Electron primitives (mocked test, does not test live Google servers)
const bundle = buildSync({
  entryPoints: [resolve('src/main/view-manager.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['electron', 'electron-store']
})

const sessionsByPartition = new Map()
const createdViews = []
const createdPopups = []

class MockBrowserWindow {
  constructor(opts) {
    this.opts = opts
    this.closed = false
    this.focused = false
    this.handlers = new Map()
    this.webContents = new MockWebContents(opts?.webPreferences?.session)
    createdPopups.push(this)
  }
  once(evt, cb) {
    if (!this.handlers.has(evt)) this.handlers.set(evt, [])
    this.handlers.get(evt).push(cb)
  }
  isDestroyed() {
    return this.closed
  }
  focus() {
    this.focused = true
  }
  close() {
    this.closed = true
    for (const cb of this.handlers.get('closed') || []) cb()
  }
}

class MockWebContents {
  constructor(sessionObj) {
    this.sessionObj = sessionObj
    this.handlers = new Map()
    this.windowOpenHandler = null
    this.loadedUrls = []
    this.closed = false
    this.destroyed = false
  }
  on(evt, cb) {
    if (!this.handlers.has(evt)) this.handlers.set(evt, [])
    this.handlers.get(evt).push(cb)
  }
  once(evt, cb) {
    this.on(evt, cb)
  }
  removeListener() {}
  setWindowOpenHandler(fn) {
    this.windowOpenHandler = fn
  }
  loadURL(url) {
    this.loadedUrls.push(url)
    return Promise.resolve()
  }
  getURL() {
    return this.loadedUrls.at(-1) || ''
  }
  getTitle() {
    return ''
  }
  isLoading() {
    return false
  }
  canGoForward() {
    return false
  }
  isDestroyed() {
    return this.destroyed
  }
  close() {
    this.closed = true
    this.destroyed = true
  }
  emit(evt, ...args) {
    for (const cb of this.handlers.get(evt) || []) cb(...args)
  }
}

class MockSession {
  constructor(partition) {
    this.partition = partition
    this.userAgent = null
    this.spellChecker = false
  }
  setUserAgent(ua) {
    this.userAgent = ua
  }
  setSpellCheckerEnabled(v) {
    this.spellChecker = v
  }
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

const mockMainWindow = {
  isDestroyed: () => false,
  webContents: { send: () => {}, isDestroyed: () => false },
  contentView: { addChildView: () => {}, removeChildView: () => {} }
}

const vmMod = { exports: {} }
const vmRequire = (id) => {
  if (id === 'electron-store') {
    return class MockStore {
      get() {
        return undefined
      }
      set() {}
    }
  }
  if (id === 'electron') {
    return {
      app: { getPath: () => 'C:\\temp', isPackaged: false },
      clipboard: { writeText: () => {} },
      desktopCapturer: { getSources: async () => [] },
      dialog: { showMessageBox: async () => ({ response: 0 }) },
      Menu: { buildFromTemplate: () => ({ popup: () => {} }) },
      session: {
        fromPartition: (partition) => {
          if (!sessionsByPartition.has(partition)) {
            sessionsByPartition.set(partition, new MockSession(partition))
          }
          return sessionsByPartition.get(partition)
        }
      },
      shell: { openExternal: async () => {} },
      systemPreferences: {},
      BrowserWindow: MockBrowserWindow,
      WebContentsView: MockWebContentsView
    }
  }
  return require(id)
}

new Function('exports', 'require', 'module', '__dirname', bundle.outputFiles[0].text)(
  vmMod.exports,
  vmRequire,
  vmMod,
  resolve('out/main')
)
const { ViewManager } = vmMod.exports

const acc1 = {
  id: '11111111-1111-4111-8111-111111111111',
  workspaceId: 'ws-1',
  appId: 'gmail',
  name: 'Work Gmail',
  url: 'https://mail.google.com/',
  muted: false,
  permissions: {
    camera: 'block',
    microphone: 'block',
    notifications: 'allow',
    screenShare: 'block',
    clipboard: 'allow',
    geolocation: 'block',
    downloads: 'allow'
  }
}

const meetAcc = {
  id: '22222222-2222-4222-8222-222222222222',
  workspaceId: 'ws-1',
  appId: 'google-meet',
  name: 'Google Meet',
  url: 'https://meet.google.com/',
  muted: false,
  permissions: acc1.permissions
}

const mockAccounts = {
  list: () => [acc1, meetAcc],
  get: (id) => (id === acc1.id ? acc1 : id === meetAcc.id ? meetAcc : undefined),
  getRawStoreAccounts: () => [acc1, meetAcc],
  getWorkspace: () => ({ id: 'ws-1', name: 'Work' }),
  activeId: () => acc1.id,
  activeWorkspaceId: () => 'ws-1',
  setActive: () => {},
  preferences: () => ({ doNotDisturb: false })
}
const mockNotifications = {
  setMonitoringEnabled: () => {},
  dismissAllCallsForAccount: () => {}
}

const vm = new ViewManager(mockMainWindow, mockAccounts, mockNotifications, () => {}, () => {})
await vm.initialize()

assert.equal(createdViews.length, 2, 'Expected 2 WebContentsViews (acc1 + meetAcc)')
const view = createdViews[0]

// 1. Verify partition & security preferences
const sess = sessionsByPartition.get(`persist:account-${acc1.id}`)
assert.ok(sess, 'Expected persist:account-${account.id} session')
assert.equal(view.opts.webPreferences.contextIsolation, true)
assert.equal(view.opts.webPreferences.nodeIntegration, false)
assert.equal(view.opts.webPreferences.sandbox, true)

// 2. Verify Chrome-compatible User-Agent without Electron/SocialHub identifiers
assert.match(sess.userAgent, new RegExp(`Chrome/${process.versions.chrome}`))
assert.doesNotMatch(sess.userAgent, /Electron|SocialHub|social-hub/i)

// 3. Verify Google auth popup handling preserves account session and secure webPreferences
const mainLoadedBeforeAuth = view.webContents.loadedUrls.length
const googleAuthRes = view.webContents.windowOpenHandler({
  url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test'
})
assert.equal(googleAuthRes.action, 'allow', 'Google auth popup must be allowed with isolated session')
assert.equal(googleAuthRes.overrideBrowserWindowOptions.webPreferences.session, sess, 'Popup must inherit exact account session')
assert.equal(googleAuthRes.overrideBrowserWindowOptions.webPreferences.contextIsolation, true)
assert.equal(googleAuthRes.overrideBrowserWindowOptions.webPreferences.nodeIntegration, false)
assert.equal(googleAuthRes.overrideBrowserWindowOptions.webPreferences.sandbox, true)
assert.equal(view.webContents.loadedUrls.length, mainLoadedBeforeAuth, 'Main view must not load auth popup URL')

// Rapid duplicate request before did-create-window must be suppressed
const rapidDupRes = view.webContents.windowOpenHandler({
  url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test'
})
assert.equal(rapidDupRes.action, 'deny', 'Rapid duplicate auth popup request must not create a second popup')
assert.equal(view.webContents.loadedUrls.length, mainLoadedBeforeAuth, 'Suppressed duplicate must not redirect main view')

// Regional accounts.google.* domain on another account must be allowed
const meetView = createdViews[1]
const regionalGoogleRes = meetView.webContents.windowOpenHandler({
  url: 'https://accounts.google.co.in/v3/signin/identifier'
})
assert.equal(regionalGoogleRes.action, 'allow', 'Regional accounts.google.* auth popup must be allowed')

// 4. Verify non-auth external URLs are denied from opening native popups (routed to temporary external view)
const viewsBeforeExternal = createdViews.length
const nonAuthRes = view.webContents.windowOpenHandler({ url: 'https://example.com/article' })
assert.equal(nonAuthRes.action, 'deny', 'Non-auth external URLs must not open native BrowserWindow popups')
assert.equal(createdViews.length, viewsBeforeExternal + 1, 'Non-auth external URL must still open in temporary external view')

// 5. Verify popup stays open during auth AND after reaching Gmail inbox (no destination handoff), and suppresses duplicates
const authPopup = {
  closed: false,
  focused: false,
  minimized: false,
  handlers: new Map(),
  isDestroyed() {
    return this.closed
  },
  isMinimized() {
    return this.minimized
  },
  restore() {
    this.minimized = false
  },
  focus() {
    this.focused = true
  },
  close() {
    this.closed = true
    for (const cb of this.handlers.get('closed') || []) cb()
  },
  once(evt, cb) {
    if (!this.handlers.has(evt)) this.handlers.set(evt, [])
    this.handlers.get(evt).push(cb)
  },
  webContents: new MockWebContents(sess)
}
view.webContents.emit('did-create-window', authPopup)

// Duplicate popup request while authPopup is open must focus existing popup and deny new window
const dupWhileOpenRes = view.webContents.windowOpenHandler({
  url: 'https://accounts.google.com/v3/signin/identifier'
})
assert.equal(dupWhileOpenRes.action, 'deny', 'Existing open auth popup must prevent duplicate popup window')
assert.equal(authPopup.focused, true, 'Existing auth popup should be focused on duplicate request')

// Intermediate auth page -> popup stays open, main view unchanged
authPopup.webContents.loadedUrls.push('https://accounts.google.com/v3/signin/identifier')
authPopup.webContents.emit('did-finish-load')
assert.equal(authPopup.closed, false, 'Popup must stay open on intermediate auth URL')
assert.equal(view.webContents.loadedUrls.length, mainLoadedBeforeAuth, 'Main view must not navigate on intermediate URL')

// Authenticated Gmail inbox -> popup stays open, NO handoff into main view
authPopup.webContents.loadedUrls.push('https://mail.google.com/mail/u/0/#inbox')
authPopup.webContents.emit('did-finish-load')
authPopup.webContents.emit('did-navigate-in-page')
assert.equal(authPopup.closed, false, 'Popup must remain open after reaching authenticated Gmail inbox')
assert.equal(view.webContents.loadedUrls.length, mainLoadedBeforeAuth, 'No authenticated destination handoff may occur into main view')

// Closing popup manually must NOT redirect main view
authPopup.close()
assert.equal(view.webContents.loadedUrls.length, mainLoadedBeforeAuth, 'Closing popup must not redirect Gmail into main view')

// 6. Verify auth popup tracking & cleanup on logout/destroy
const fakePopup = {
  closed: false,
  isDestroyed() {
    return this.closed
  },
  isMinimized() {
    return false
  },
  restore() {},
  focus() {},
  close() {
    this.closed = true
  },
  once() {},
  webContents: new MockWebContents(sess)
}
view.webContents.emit('did-create-window', fakePopup)
vm.switchUser(null)
assert.equal(fakePopup.closed, true, 'Auth popups must close on logout')

// 7. Verify source still enforces session isolation
const vmSrc = readFileSync(resolve('src/main/view-manager.ts'), 'utf8')
assert.match(vmSrc, /persist:account-\$\{accountId\}/)
assert.match(vmSrc, /persist:account-\$\{account\.id\}/)

console.log('ALL GOOGLE POPUP & SESSION ISOLATION TESTS PASSED (MOCKED)')
