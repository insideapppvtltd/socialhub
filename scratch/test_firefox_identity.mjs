import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'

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

class MockWebContents {
  constructor(sessionObj) {
    this.sessionObj = sessionObj
    this.handlers = new Map()
    this.windowOpenHandler = null
    this.loadedUrls = []
    this.userAgent = null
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
  setUserAgent(ua) {
    this.userAgent = ua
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
    this.destroyed = true
  }
}

class MockSession {
  constructor(partition) {
    this.partition = partition
    this.userAgent = null
    this.beforeSendHeadersCount = 0
    this.beforeSendHeadersHandler = null
    this.webRequest = {
      onBeforeSendHeaders: (fn) => {
        this.beforeSendHeadersCount++
        this.beforeSendHeadersHandler = fn
      }
    }
  }
  setUserAgent(ua) {
    this.userAgent = ua
  }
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

const mockMainWindow = {
  isDestroyed: () => false,
  webContents: { send: () => {}, isDestroyed: () => false },
  contentView: { addChildView: () => {}, removeChildView: () => {} }
}

const vmMod = { exports: {} }
const vmRequire = (id) => {
  if (id === 'electron-store') {
    return class MockStore {
      get() { return undefined }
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

const defaultPerms = {
  camera: 'block',
  microphone: 'block',
  notifications: 'allow',
  screenShare: 'block',
  clipboard: 'allow',
  geolocation: 'block',
  downloads: 'allow'
}

const accounts = [
  { id: '11111111-1111-4111-8111-111111111111', workspaceId: 'ws-1', appId: 'whatsapp', name: 'WhatsApp', url: 'https://web.whatsapp.com/', muted: false, permissions: defaultPerms },
  { id: '22222222-2222-4222-8222-222222222222', workspaceId: 'ws-1', appId: 'instagram', name: 'Instagram', url: 'https://www.instagram.com/', muted: false, permissions: defaultPerms },
  { id: '33333333-3333-4333-8333-333333333333', workspaceId: 'ws-1', appId: 'telegram', name: 'Telegram', url: 'https://web.telegram.org/', muted: false, permissions: defaultPerms },
  { id: '44444444-4444-4444-8444-444444444444', workspaceId: 'ws-1', appId: 'gmail', name: 'Gmail', url: 'https://mail.google.com/', muted: false, permissions: defaultPerms },
  { id: '55555555-5555-4555-8555-555555555555', workspaceId: 'ws-1', appId: 'google-meet', name: 'Google Meet', url: 'https://meet.google.com/', muted: false, permissions: defaultPerms },
  { id: '66666666-6666-4666-8666-666666666666', workspaceId: 'ws-1', appId: 'microsoft-teams', name: 'Teams', url: 'https://teams.microsoft.com/', muted: false, permissions: defaultPerms },
  { id: '77777777-7777-4777-8777-777777777777', workspaceId: 'ws-1', appId: 'zoom', name: 'Zoom', url: 'https://app.zoom.us/wc', muted: false, permissions: defaultPerms }
]

const newAcc = {
  id: '88888888-8888-4888-8888-888888888888',
  workspaceId: 'ws-1',
  appId: 'slack',
  name: 'Slack',
  url: 'https://app.slack.com/',
  muted: false,
  permissions: defaultPerms
}

const mockAccounts = {
  list: () => accounts,
  get: (id) => accounts.find((a) => a.id === id),
  getRawStoreAccounts: () => accounts,
  getWorkspace: () => ({ id: 'ws-1', name: 'Work' }),
  activeId: () => accounts[0].id,
  activeWorkspaceId: () => 'ws-1',
  setActive: () => {},
  add: (input) => {
    const added = { ...newAcc, ...input }
    accounts.push(added)
    return added
  },
  preferences: () => ({ doNotDisturb: false })
}

const vm = new ViewManager(
  mockMainWindow,
  mockAccounts,
  { setMonitoringEnabled: () => {}, dismissAllCallsForAccount: () => {} },
  () => {},
  () => {}
)
await vm.initialize()

assert.equal(createdViews.length, 7, 'Expected 7 WebContentsViews for all initial accounts')

// 1. Verify every account view & session uses Firefox UA, secure webPreferences, and strips Chromium client hints
for (let i = 0; i < accounts.length; i++) {
  const acc = accounts[i]
  const view = createdViews[i]
  const sess = sessionsByPartition.get(`persist:account-${acc.id}`)
  assert.ok(sess, `Expected partition persist:account-${acc.id}`)
  assert.equal(sess.userAgent, FIREFOX_UA, `Session UA must be Firefox for ${acc.appId}`)
  assert.equal(view.webContents.userAgent, FIREFOX_UA, `WebContents UA must be Firefox for ${acc.appId}`)
  assert.equal(sess.beforeSendHeadersCount, 1, `onBeforeSendHeaders must be registered once for ${acc.appId}`)
  assert.equal(view.opts.webPreferences.contextIsolation, true)
  assert.equal(view.opts.webPreferences.nodeIntegration, false)
  assert.equal(view.opts.webPreferences.sandbox, true)

  let filteredHeaders
  sess.beforeSendHeadersHandler(
    {
      requestHeaders: {
        'User-Agent': 'Mozilla/5.0 Chrome/130.0.0.0',
        'sec-ch-ua': '"Chromium";v="130"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"',
        'sec-ch-ua-full-version-list': '"Chromium";v="130.0.0.0"',
        'sec-ch-ua-platform-version': '"15.0.0"',
        'sec-ch-ua-arch': '"x86"',
        Authorization: 'Bearer token-123'
      }
    },
    (res) => { filteredHeaders = res.requestHeaders }
  )
  assert.equal(filteredHeaders['User-Agent'], FIREFOX_UA)
  assert.equal(filteredHeaders['sec-ch-ua'], undefined)
  assert.equal(filteredHeaders['sec-ch-ua-mobile'], undefined)
  assert.equal(filteredHeaders['sec-ch-ua-platform'], undefined)
  assert.equal(filteredHeaders['sec-ch-ua-full-version-list'], undefined)
  assert.equal(filteredHeaders['sec-ch-ua-platform-version'], undefined)
  assert.equal(filteredHeaders['sec-ch-ua-arch'], undefined)
  assert.equal(filteredHeaders['Authorization'], 'Bearer token-123')
}

// 2. Verify temporary external view inherits Firefox UA + same account session
const viewsBeforeTemp = createdViews.length
createdViews[0].webContents.windowOpenHandler({ url: 'https://example.com/external' })
assert.equal(createdViews.length, viewsBeforeTemp + 1)
const tempView = createdViews[viewsBeforeTemp]
assert.equal(tempView.webContents.userAgent, FIREFOX_UA, 'Temporary external view must use Firefox UA')
assert.equal(tempView.opts.webPreferences.session, sessionsByPartition.get(`persist:account-${accounts[0].id}`))

// 3. Verify newly added account receives Firefox UA + client-hint removal without duplicate listeners
vm.addAccount({ appId: 'slack', name: 'Slack', url: 'https://app.slack.com/', workspaceId: 'ws-1' })
const newView = createdViews.at(-1)
const newSess = sessionsByPartition.get(`persist:account-${newAcc.id}`)
assert.ok(newSess, 'New account must have persist:account-<id> session')
assert.equal(newSess.userAgent, FIREFOX_UA)
assert.equal(newView.webContents.userAgent, FIREFOX_UA)
assert.equal(newSess.beforeSendHeadersCount, 1)

// 3b. Verify newly created workspace + new Gmail account + reused session in temp view
const ws2GmailId = '99999999-9999-4999-8999-999999999999'
mockAccounts.setActiveWorkspace = () => {}
mockAccounts.add = (name, appId, url, workspaceId) => {
  const added = {
    id: ws2GmailId,
    workspaceId: workspaceId || 'ws-2',
    appId: appId || 'gmail',
    name: name || 'Gmail Work 2',
    url: url || 'https://mail.google.com/',
    muted: false,
    permissions: defaultPerms
  }
  accounts.push(added)
  return added
}
vm.addAccount('Gmail Work 2', 'gmail', 'https://mail.google.com/', 'ws-2')
const ws2GmailView = createdViews.at(-1)
const ws2GmailSess = sessionsByPartition.get(`persist:account-${ws2GmailId}`)
assert.ok(ws2GmailSess, 'New workspace Gmail account must use persist:account-<id>')
assert.equal(ws2GmailSess.userAgent, FIREFOX_UA)
assert.equal(ws2GmailView.webContents.userAgent, FIREFOX_UA)
assert.equal(ws2GmailSess.beforeSendHeadersCount, 1)

// Reusing that session via external link temp view must not register duplicate header listeners
ws2GmailView.webContents.windowOpenHandler({ url: 'https://example.com/docs' })
const ws2TempView = createdViews.at(-1)
assert.equal(ws2TempView.opts.webPreferences.session, ws2GmailSess)
assert.equal(ws2TempView.webContents.userAgent, FIREFOX_UA)
assert.equal(ws2GmailSess.beforeSendHeadersCount, 1)

// 4. Verify temporary test files, IPC, and UI entry points are removed
assert.equal(existsSync(resolve('src/renderer/long-press.ts')), false, 'long-press.ts must be removed')
assert.equal(existsSync(resolve('scratch/test_google_browser_test.mjs')), false, 'test_google_browser_test.mjs must be removed')

const vmSrc = readFileSync(resolve('src/main/view-manager.ts'), 'utf8')
const ipcSrc = readFileSync(resolve('src/main/ipc.ts'), 'utf8')
const preloadSrc = readFileSync(resolve('src/preload/index.ts'), 'utf8')
const appSrc = readFileSync(resolve('src/renderer/App.tsx'), 'utf8')

assert.doesNotMatch(vmSrc, /openGoogleBrowserTest|CHROME_USER_AGENT|googleTestWindows/)
assert.doesNotMatch(ipcSrc, /hub:open-google-browser-test/)
assert.doesNotMatch(preloadSrc, /openGoogleBrowserTest/)
assert.doesNotMatch(appSrc, /google-browser-test|createLongPressController|brandLongPress/)

const siteSrc = readFileSync(resolve('src/preload/site.ts'), 'utf8')
assert.match(siteSrc, /webFrame\.executeJavaScript/)
assert.match(siteSrc, /'userAgentData'/)
assert.match(siteSrc, /'vendor'/)
assert.match(siteSrc, /x-requested-with|webFrame/)
assert.match(vmSrc, /lower === 'x-requested-with'/)

console.log('ALL FIREFOX IDENTITY & CLEANUP TESTS PASSED (MOCKED)')
