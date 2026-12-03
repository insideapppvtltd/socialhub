import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

// 1. Bundle AccountManager with mocked electron-store backed by a temporary JSON file
const tempDir = mkdtempSync(join(tmpdir(), 'socialhub-downloads-test-'))
const storeFile = join(tempDir, 'store.json')
const sampleFile = join(tempDir, 'WhatsApp Image 2026-12-03.jpeg')
writeFileSync(sampleFile, 'fake-image-bytes', 'utf8')

function loadAccountManager() {
  const bundle = buildSync({
    entryPoints: [resolve('src/main/account-manager.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['electron', 'electron-store']
  })
  const mod = { exports: {} }
  const customRequire = (id) => {
    if (id === 'electron-store') {
      return class MockStore {
        constructor({ defaults }) {
          this.defaults = defaults
        }
        _read() {
          if (!existsSync(storeFile)) return structuredClone(this.defaults)
          return { ...structuredClone(this.defaults), ...JSON.parse(readFileSync(storeFile, 'utf8')) }
        }
        get(key) {
          return this._read()[key]
        }
        set(key, val) {
          const data = this._read()
          data[key] = val
          writeFileSync(storeFile, JSON.stringify(data, null, 2), 'utf8')
        }
      }
    }
    if (id === 'electron') return {}
    return require(id)
  }
  new Function('exports', 'require', 'module', bundle.outputFiles[0].text)(mod.exports, customRequire, mod)
  return mod.exports.AccountManager
}

try {
  // Test 1 & 2: Download history creation, persistence, completed and interrupted/failed states
  const AccountManager1 = loadAccountManager()
  const am1 = new AccountManager1()
  assert.deepEqual(am1.getDownloads(), [], 'Initial downloads history should be empty')

  am1.upsertDownload({
    id: 'dl-1',
    accountId: 'acc-1',
    accountName: 'Work WhatsApp',
    platformName: 'WhatsApp',
    filename: 'WhatsApp Image 2026-12-03.jpeg',
    receivedBytes: 1024,
    totalBytes: 1024,
    state: 'completed',
    path: sampleFile,
    startedAt: 1000,
    completedAt: 1500
  })

  am1.upsertDownload({
    id: 'dl-2',
    accountId: 'acc-1',
    filename: 'large-video.mp4',
    receivedBytes: 500,
    totalBytes: 5000,
    state: 'progressing',
    path: join(tempDir, 'large-video.mp4'),
    startedAt: 2000
  })

  am1.upsertDownload({
    id: 'dl-3',
    accountId: 'acc-2',
    filename: 'broken.zip',
    receivedBytes: 100,
    totalBytes: 1000,
    state: 'interrupted',
    startedAt: 1800,
    completedAt: 1900
  })

  assert.equal(am1.getDownloads().length, 3, 'All 3 download states should persist')

  // Test 8: Restart restoration reconciles stale progressing downloads to interrupted while keeping completed downloads
  const AccountManager2 = loadAccountManager()
  const am2 = new AccountManager2()
  const restored = am2.getDownloads()
  assert.equal(restored.length, 3, 'Downloads should survive restart')
  assert.equal(restored.find((d) => d.id === 'dl-1')?.state, 'completed')
  assert.equal(restored.find((d) => d.id === 'dl-2')?.state, 'interrupted', 'Stale progressing download should reconcile to interrupted on restart')
  assert.equal(restored.find((d) => d.id === 'dl-3')?.state, 'interrupted')

  // Test 6: Clear history & remove item must NOT delete actual downloaded files, and preserves active downloads
  am2.upsertDownload({
    id: 'dl-active',
    accountId: 'acc-1',
    filename: 'active.pdf',
    receivedBytes: 250,
    totalBytes: 1000,
    state: 'progressing',
    startedAt: 3000
  })

  am2.removeDownload('dl-active')
  assert.ok(am2.getDownloads().some((d) => d.id === 'dl-active'), 'Active progressing download must not be removed')

  am2.removeDownload('dl-3')
  assert.equal(am2.getDownloads().some((d) => d.id === 'dl-3'), false, 'Non-active download should be removable')

  am2.clearDownloads()
  assert.deepEqual(
    am2.getDownloads().map((d) => d.id),
    ['dl-active'],
    'clearDownloads should clear completed/interrupted history while preserving active download'
  )
  assert.ok(existsSync(sampleFile), 'Clearing download history must NEVER delete downloaded files from disk')

  // Test 4, 5, 7: IPC open-download, show-download-in-folder, and missing-file handling
  const ipcBundle = buildSync({
    entryPoints: [resolve('src/main/ipc.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['electron', 'electron-store']
  })
  const handlers = new Map()
  const openedPaths = []
  const shownFolders = []
  const mockWin = { webContents: { id: 1, send: () => {} }, isDestroyed: () => false }
  const ipcMod = { exports: {} }
  const ipcRequire = (id) => {
    if (id === 'electron') {
      return {
        clipboard: { writeText: () => {} },
        shell: {
          openPath: async (p) => {
            openedPaths.push(p)
            return ''
          },
          showItemInFolder: (p) => {
            shownFolders.push(p)
          }
        },
        ipcMain: {
          handle: (ch, fn) => handlers.set(ch, fn),
          on: () => {}
        }
      }
    }
    return require(id)
  }
  new Function('exports', 'require', 'module', ipcBundle.outputFiles[0].text)(ipcMod.exports, ipcRequire, ipcMod)

  am2.upsertDownload({
    id: 'dl-open-ok',
    accountId: 'acc-1',
    filename: 'WhatsApp Image 2026-12-03.jpeg',
    receivedBytes: 1024,
    totalBytes: 1024,
    state: 'completed',
    path: sampleFile,
    startedAt: 4000,
    completedAt: 4100
  })
  am2.upsertDownload({
    id: 'dl-missing',
    accountId: 'acc-1',
    filename: 'missing.pdf',
    receivedBytes: 50,
    totalBytes: 50,
    state: 'completed',
    path: join(tempDir, 'does-not-exist.pdf'),
    startedAt: 4200,
    completedAt: 4300
  })

  ipcMod.exports.registerIpc(
    mockWin,
    am2,
    { listAccounts: () => [], get: () => null },
    {},
    () => ({}),
    () => {},
    'file://'
  )

  const fakeEvent = { sender: mockWin.webContents, senderFrame: { url: 'file:///index.html' } }
  const openOk = await handlers.get('hub:open-download')(fakeEvent, 'dl-open-ok')
  assert.deepEqual(openOk, { ok: true })
  assert.deepEqual(openedPaths, [sampleFile], 'hub:open-download should invoke shell.openPath')

  const showOk = handlers.get('hub:show-download-in-folder')(fakeEvent, 'dl-open-ok')
  assert.deepEqual(showOk, { ok: true })
  assert.deepEqual(shownFolders, [sampleFile], 'hub:show-download-in-folder should invoke shell.showItemInFolder')

  const openMissing = await handlers.get('hub:open-download')(fakeEvent, 'dl-missing')
  assert.equal(openMissing.ok, false, 'Missing file should return ok: false')
  assert.match(openMissing.error, /not found/i)

  const showMissing = handlers.get('hub:show-download-in-folder')(fakeEvent, 'dl-missing')
  assert.equal(showMissing.ok, false, 'Missing file show-in-folder should return ok: false')

  // Test 3, 9, 10: Sidebar UI, single will-download listener, and session partition preservation
  const appSrc = readFileSync(resolve('src/renderer/App.tsx'), 'utf8')
  const vmSrc = readFileSync(resolve('src/main/view-manager.ts'), 'utf8')
  const dcSrc = readFileSync(resolve('src/renderer/DownloadsCenter.tsx'), 'utf8')

  assert.doesNotMatch(appSrc, /className="download-status"/, 'Inline sidebar download item must be removed')
  assert.match(appSrc, /downloads-nav-btn/, 'Dedicated Downloads sidebar nav item must exist')
  assert.match(appSrc, /downloads-count-badge/, 'Download count badge must exist beside Downloads item')
  assert.match(appSrc, /<DownloadsCenter/, 'DownloadsCenter component must be mounted in App.tsx')
  assert.match(dcSrc, /No downloads yet/, 'DownloadsCenter must handle empty history')

  const willDownloadMatches = vmSrc.match(/\.on\('will-download'/g) || []
  assert.equal(willDownloadMatches.length, 1, 'Must not register duplicate will-download listeners')
  assert.match(vmSrc, /persist:account-\$\{account\.id\}/, 'Account session partition convention must remain intact')

  console.log('ALL DOWNLOADS CENTER TESTS PASSED')
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}
