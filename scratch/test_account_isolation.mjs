import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)

// Bundle AccountManager and PasswordManager with in-memory Store + deterministic mock encryption
const amBundle = buildSync({
  entryPoints: [resolve('src/main/account-manager.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['electron', 'electron-store']
})

const pmBundle = buildSync({
  entryPoints: [resolve('src/main/password-manager.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['electron', 'electron-store']
})

const storeBacking = new Map()
class SharedMockStore {
  constructor(opts) {
    this.name = opts?.name || 'default'
    if (!storeBacking.has(this.name)) {
      storeBacking.set(this.name, new Map(Object.entries(structuredClone(opts?.defaults || {}))))
    }
    this.map = storeBacking.get(this.name)
  }
  get(key) {
    return this.map.get(key)
  }
  set(key, value) {
    this.map.set(key, structuredClone(value))
  }
}

function loadCjs(bundle) {
  const mod = { exports: {} }
  const req = (id) => {
    if (id === 'electron-store') return SharedMockStore
    if (id === 'electron') {
      return {
        app: { getPath: () => 'C:\\temp' },
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
          decryptString: (b) => b.toString('utf8').replace(/^enc:/, '')
        }
      }
    }
    return require(id)
  }
  new Function('exports', 'require', 'module', bundle.outputFiles[0].text)(mod.exports, req, mod)
  return mod.exports
}

const { AccountManager } = loadCjs(amBundle)
const { PasswordManager } = loadCjs(pmBundle)

const accounts = new AccountManager()
const passwords = new PasswordManager('social-hub-passwords', {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(`enc:${s}`, 'utf8').toString('base64'),
  decrypt: (b) => Buffer.from(b, 'base64').toString('utf8').replace(/^enc:/, '')
})

// Setup User A, User B, User C
const UID_A = 'user-a'
const UID_B = 'user-b'
const UID_C = 'user-c'

accounts.setCurrentUser(UID_A)
const wsAPersonal = accounts.addWorkspace('A Personal', UID_A)
const wsAShared = accounts.addWorkspace('A Shared', UID_A)
const accAPersonal = accounts.add('GitHub A', 'custom', 'https://github.com', wsAPersonal.id)
const accAShared = accounts.add('Shared Portal', 'custom', 'https://shared.example.com', wsAShared.id)

// 1 & 2. User A creates notification and download
accounts.addNotification({
  userId: UID_A,
  workspaceId: wsAPersonal.id,
  workspaceName: wsAPersonal.name,
  accountId: accAPersonal.id,
  accountName: accAPersonal.name,
  type: 'chat',
  title: 'Message for A',
  body: 'Secret A notification'
})
accounts.upsertDownload({
  id: 'dl-a-1',
  userId: UID_A,
  workspaceId: wsAPersonal.id,
  accountId: accAPersonal.id,
  accountName: accAPersonal.name,
  filename: 'report-a.pdf',
  receivedBytes: 100,
  totalBytes: 100,
  state: 'completed',
  path: 'C:\\Downloads\\report-a.pdf',
  startedAt: Date.now(),
  completedAt: Date.now()
})

// 3. User A saves personal password and shared workspace password
const credAPersonal = passwords.saveCredential(
  wsAPersonal.id,
  accAPersonal.id,
  'https://github.com',
  'userA@example.com',
  'pass-A-personal'
)
const credAShared = passwords.saveCredential(
  wsAShared.id,
  accAShared.id,
  'https://shared.example.com',
  'team@example.com',
  'pass-shared-team'
)

// Switch to User B (unrelated first, no shared workspace yet)
accounts.setCurrentUser(UID_B)
const wsBPersonal = accounts.addWorkspace('B Personal', UID_B)
const accBPersonal = accounts.add('GitHub B', 'custom', 'https://github.com', wsBPersonal.id)
const credBPersonal = passwords.saveCredential(
  wsBPersonal.id,
  accBPersonal.id,
  'https://github.com',
  'userB@example.com',
  'pass-B-personal'
)

assert.equal(accounts.getNotifications().length, 0, 'User B must NOT see User A notifications')
assert.equal(accounts.getDownloads().length, 0, 'User B must NOT see User A downloads')
const bSummaries = passwords.listSummaries(accounts.listWorkspaces(), accounts.list())
assert.equal(bSummaries.length, 1, 'User B must only see B personal password')
assert.equal(bSummaries[0].id, credBPersonal.id)
assert.equal(passwords.queryMatches(wsBPersonal.id, 'https://github.com', accounts.list()).length, 1)
assert.throws(() => passwords.getDecryptedPassword(credAPersonal.id, wsBPersonal.id), /isolation violation/)

// 4 & 5. Owner A shares wsAShared with Collaborator B and Collaborator C
accounts.reconcileRemoteWorkspaces([
  { ws_id: wsBPersonal.id, ws_name: wsBPersonal.name, ws_owner_id: UID_B, ws_users_ids: [UID_B] },
  { ws_id: wsAShared.id, ws_name: wsAShared.name, ws_owner_id: UID_A, ws_users_ids: [UID_A, UID_B, UID_C] }
])
const bSharedSummaries = passwords.listSummaries(accounts.listWorkspaces(), accounts.list())
assert.ok(bSharedSummaries.some((s) => s.id === credAShared.id), 'Authorized Collaborator B must access shared workspace password')
assert.ok(!bSharedSummaries.some((s) => s.id === credAPersonal.id), 'Collaborator B must NOT see Owner A personal password')
assert.equal(
  passwords.queryMatches(wsBPersonal.id, 'https://shared.example.com', accounts.list()).length,
  0,
  'Shared password must NOT leak into B personal workspace'
)
assert.equal(
  passwords.queryMatches(wsAShared.id, 'https://shared.example.com', accounts.list()).length,
  1,
  'Autofill must work for B inside the shared workspace'
)

// 6, 7, 8, 9. Owner A removes Collaborator B -> B loses local & summary access, while A, C, and B personal remain intact
const reconcileAfterRemoval = accounts.reconcileRemoteWorkspaces([
  { ws_id: wsBPersonal.id, ws_name: wsBPersonal.name, ws_owner_id: UID_B, ws_users_ids: [UID_B] }
])
assert.deepEqual(reconcileAfterRemoval.removed, [wsAShared.id])
// Simulate ipc.ts hub:reconcile-remote-workspaces revoking cached credentials for removed workspace
// Note: in single-machine test store, deleting for workspace simulates B's machine cache revocation;
// first verify B cannot list/autofill even before cache cleanup, and verify B personal remains intact:
assert.equal(
  passwords.listSummaries(accounts.listWorkspaces(), accounts.list()).some((s) => s.id === credAShared.id),
  false,
  'Removed Collaborator B must immediately lose access to shared workspace password'
)
assert.equal(accounts.getWorkspace(wsAShared.id), undefined)

// 10. Switch back to User A -> User A restores A notifications, downloads, and passwords
accounts.setCurrentUser(UID_A)
assert.equal(accounts.getNotifications().length, 1)
assert.equal(accounts.getNotifications()[0].title, 'Message for A')
assert.equal(accounts.getDownloads().length, 1)
assert.equal(accounts.getDownloads()[0].filename, 'report-a.pdf')
const aSummaries = passwords.listSummaries(accounts.listWorkspaces(), accounts.list())
assert.ok(aSummaries.some((s) => s.id === credAPersonal.id))
assert.ok(aSummaries.some((s) => s.id === credAShared.id))
assert.ok(!aSummaries.some((s) => s.id === credBPersonal.id))

// Collaborator C retains access
accounts.setCurrentUser(UID_C)
accounts.reconcileRemoteWorkspaces([
  { ws_id: wsAShared.id, ws_name: wsAShared.name, ws_owner_id: UID_A, ws_users_ids: [UID_A, UID_C] }
])
assert.ok(
  passwords.listSummaries(accounts.listWorkspaces(), accounts.list()).some((s) => s.id === credAShared.id),
  'Authorized Collaborator C must retain access'
)

// 12. Explicit logout clears ONLY logged-out user's notifications and download history (not A's, not passwords)
accounts.addNotification({
  userId: UID_C,
  workspaceId: wsAShared.id,
  workspaceName: wsAShared.name,
  accountId: accAShared.id,
  accountName: accAShared.name,
  type: 'chat',
  title: 'Message for C',
  body: 'C notif'
})
accounts.upsertDownload({
  id: 'dl-c-1',
  userId: UID_C,
  workspaceId: wsAShared.id,
  accountId: accAShared.id,
  accountName: accAShared.name,
  filename: 'file-c.zip',
  receivedBytes: 50,
  totalBytes: 50,
  state: 'completed',
  path: 'C:\\Downloads\\file-c.zip',
  startedAt: Date.now(),
  completedAt: Date.now()
})
accounts.clearNotificationsForUser(UID_C)
accounts.clearDownloadsForUser(UID_C)
assert.equal(accounts.getNotifications().length, 0, 'Logged-out user C notifications must be cleared')
assert.equal(accounts.getDownloads().length, 0, 'Logged-out user C downloads must be cleared')

// Verify User A's records were NOT cleared by User C's logout
accounts.setCurrentUser(UID_A)
assert.equal(accounts.getNotifications().length, 1, 'User A notifications must survive User C logout')
assert.equal(accounts.getDownloads().length, 1, 'User A downloads must survive User C logout')

// 11. Verify delayed download/IPC guards & logout hook in source
const vmSrc = readFileSync(resolve('src/main/view-manager.ts'), 'utf8')
assert.match(vmSrc, /const initiatingUserId = this\.accounts\.getCurrentUser\(\)/)
assert.match(vmSrc, /const isSameUserActive = \(\): boolean => this\.accounts\.getCurrentUser\(\) === initiatingUserId/)

const ipcSrc = readFileSync(resolve('src/main/ipc.ts'), 'utf8')
assert.match(ipcSrc, /ipcMain\.handle\('hub:clear-user-activity-on-logout'/)
assert.match(ipcSrc, /const isWorkspaceAuthorized = \(workspaceId: string\): boolean/)

const appSrc = readFileSync(resolve('src/renderer/App.tsx'), 'utf8')
assert.match(appSrc, /clearUserActivityOnLogout\?\.\(\)/)

console.log('ALL ACCOUNT ISOLATION, SHARED PASSWORDS, REVOCATION, AND LOGOUT TESTS PASSED (MOCKED)')
