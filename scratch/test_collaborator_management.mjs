import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

// Bundle firebase-workspaces.ts with mocked firebase/firestore (mocked test, does not hit live Firestore)
const wsBundle = buildSync({
  entryPoints: [path.resolve('src/renderer/firebase-workspaces.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  define: { 'import.meta.env': '{}' },
  external: ['firebase/firestore', 'firebase/auth']
})

const storeDocs = new Map()
let failNextUpdate = false

const mockFirestoreModule = {
  collection: (_db, name) => ({ name }),
  doc: (_db, coll, id) => ({ path: `${coll}/${id}`, coll, id }),
  getDoc: async (ref) => {
    const data = storeDocs.get(ref.path)
    return {
      exists: () => Boolean(data),
      data: () => (data ? structuredClone(data) : undefined)
    }
  },
  getDocs: async () => ({ docs: [] }),
  query: (...args) => args,
  where: (...args) => args,
  limit: (n) => n,
  setDoc: async (ref, data) => {
    storeDocs.set(ref.path, structuredClone(data))
  },
  updateDoc: async (ref, patch) => {
    if (failNextUpdate) {
      failNextUpdate = false
      const err = new Error('Simulated Firestore permission error')
      err.code = 'permission-denied'
      throw err
    }
    const curr = storeDocs.get(ref.path) || {}
    const next = { ...curr }
    for (const [k, v] of Object.entries(patch)) {
      if (v && v.__op === 'arrayUnion') {
        const set = new Set(Array.isArray(next[k]) ? next[k] : [])
        for (const item of v.items) set.add(item)
        next[k] = [...set]
      } else if (v && v.__op === 'arrayRemove') {
        const removeSet = new Set(v.items)
        next[k] = (Array.isArray(next[k]) ? next[k] : []).filter((x) => !removeSet.has(x))
      } else if (v && v.__op === 'serverTimestamp') {
        next[k] = Date.now()
      } else {
        next[k] = v
      }
    }
    storeDocs.set(ref.path, next)
  },
  deleteDoc: async (ref) => { storeDocs.delete(ref.path) },
  deleteField: () => ({ __op: 'deleteField' }),
  arrayUnion: (...items) => ({ __op: 'arrayUnion', items }),
  arrayRemove: (...items) => ({ __op: 'arrayRemove', items }),
  serverTimestamp: () => ({ __op: 'serverTimestamp' }),
  runTransaction: async (_db, fn) => {
    const tx = {
      get: async (ref) => mockFirestoreModule.getDoc(ref),
      update: (ref, patch) => {
        if (failNextUpdate) {
          failNextUpdate = false
          const err = new Error('Simulated Firestore rejection')
          err.code = 'permission-denied'
          throw err
        }
        const curr = storeDocs.get(ref.path) || {}
        const next = { ...curr }
        for (const [k, v] of Object.entries(patch)) {
          if (v && v.__op === 'arrayUnion') {
            const set = new Set(Array.isArray(next[k]) ? next[k] : [])
            for (const item of v.items) set.add(item)
            next[k] = [...set]
          } else if (v && v.__op === 'arrayRemove') {
            const removeSet = new Set(v.items)
            next[k] = (Array.isArray(next[k]) ? next[k] : []).filter((x) => !removeSet.has(x))
          } else if (v && v.__op === 'serverTimestamp') {
            next[k] = Date.now()
          } else {
            next[k] = v
          }
        }
        storeDocs.set(ref.path, next)
      }
    }
    return await fn(tx)
  }
}

const localStorageMap = new Map()
const mockLocalStorage = {
  getItem: (k) => (localStorageMap.has(k) ? localStorageMap.get(k) : null),
  setItem: (k, v) => { localStorageMap.set(k, String(v)) },
  removeItem: (k) => { localStorageMap.delete(k) }
}
globalThis.localStorage = mockLocalStorage
globalThis.window = { localStorage: mockLocalStorage }

const wsMod = { exports: {} }
const customRequire = (id) => {
  if (id === 'firebase/firestore') return mockFirestoreModule
  if (id === 'firebase/auth') return {}
  return require(id)
}
new Function('exports', 'require', 'module', wsBundle.outputFiles[0].text)(wsMod.exports, customRequire, wsMod)

const {
  addWorkspaceCollaborator,
  removeWorkspaceCollaborator,
  transferWorkspaceOwnership,
  isAuthorizedUser,
  getLocalWorkspaceOwners
} = wsMod.exports

const ownerUser = { uid: 'uid-owner-1' }
const collabUserA = { uid: 'uid-collab-a' }
const collabUserB = { uid: 'uid-collab-b' }
const outsiderUser = { uid: 'uid-outsider' }
const wsId = 'ws-collab-1'
const mockDb = {}

storeDocs.set(`workspaces/${wsId}`, {
  ws_id: wsId,
  ws_name: 'Team Workspace',
  ws_owner_id: ownerUser.uid,
  ws_users_ids: [ownerUser.uid, collabUserA.uid, collabUserB.uid],
  ws_apps: [{ ws_app_id: 'app-1', ws_app_name: 'Gmail', ws_app_link: 'https://mail.google.com/' }],
  ws_status: 1
})

// 1. Authorization: non-owner cannot remove or transfer
{
  const rem = await removeWorkspaceCollaborator(collabUserA, wsId, collabUserB.uid, mockDb)
  assert.equal(rem.removed, false, 'Non-owner must not remove collaborators')
  const tr = await transferWorkspaceOwnership(collabUserA, wsId, collabUserB.uid, mockDb)
  assert.equal(tr.transferred, false, 'Non-owner must not transfer ownership')
}

// 2. Self-transfer & non-collaborator transfer rejected
{
  const selfTr = await transferWorkspaceOwnership(ownerUser, wsId, ownerUser.uid, mockDb)
  assert.equal(selfTr.transferred, false, 'Owner cannot transfer ownership to themselves')
  const outsiderTr = await transferWorkspaceOwnership(ownerUser, wsId, outsiderUser.uid, mockDb)
  assert.equal(outsiderTr.transferred, false, 'Cannot transfer ownership to non-collaborator')
}

// 3. Removal failure handling keeps stored state intact
{
  const ownerRem = await removeWorkspaceCollaborator(ownerUser, wsId, ownerUser.uid, mockDb)
  assert.equal(ownerRem.removed, false, 'Cannot remove workspace owner')

  failNextUpdate = true
  const failedRem = await removeWorkspaceCollaborator(ownerUser, wsId, collabUserB.uid, mockDb)
  assert.equal(failedRem.removed, false, 'Simulated Firestore failure must return removed: false')
  assert.deepEqual(storeDocs.get(`workspaces/${wsId}`).ws_users_ids, [ownerUser.uid, collabUserA.uid, collabUserB.uid])
}

// 4. Successful collaborator removal updates ws_users_ids while preserving owner, remaining collaborator, and apps
{
  const remOk = await removeWorkspaceCollaborator(ownerUser, wsId, collabUserB.uid, mockDb)
  assert.equal(remOk.removed, true)
  const doc = storeDocs.get(`workspaces/${wsId}`)
  assert.deepEqual(doc.ws_users_ids, [ownerUser.uid, collabUserA.uid])
  assert.equal(doc.ws_owner_id, ownerUser.uid)
  assert.equal(doc.ws_apps.length, 1)
  assert.equal(isAuthorizedUser(collabUserB.uid, doc), false, 'Removed user must lose access')
}

// 5. Re-invite collabUserB, then test ownership transfer to collabUserA
{
  const addRes = await addWorkspaceCollaborator(ownerUser, wsId, collabUserB.uid, mockDb)
  assert.equal(addRes.added, true, 'Existing collaborator invitation must still work')

  const trRes = await transferWorkspaceOwnership(ownerUser, wsId, collabUserA.uid, mockDb)
  assert.equal(trRes.transferred, true)
  assert.equal(trRes.newOwnerUid, collabUserA.uid)

  const doc = storeDocs.get(`workspaces/${wsId}`)
  assert.equal(doc.ws_owner_id, collabUserA.uid, 'ws_owner_id must become new owner UID')
  assert.ok(doc.ws_users_ids.includes(collabUserA.uid), 'New owner must remain in ws_users_ids')
  assert.ok(doc.ws_users_ids.includes(ownerUser.uid), 'Previous owner must remain in ws_users_ids')
  assert.ok(doc.ws_users_ids.includes(collabUserB.uid), 'Other collaborators must retain access')
  assert.equal(doc.ws_apps.length, 1, 'Workspace apps must remain intact')
  assert.equal(getLocalWorkspaceOwners()[wsId], collabUserA.uid, 'Local owner cache must update')

  // Previous owner retains access as collaborator, but loses owner privileges
  assert.equal(isAuthorizedUser(ownerUser.uid, doc), true)
  const prevOwnerAttempt = await removeWorkspaceCollaborator(ownerUser, wsId, collabUserB.uid, mockDb)
  assert.equal(prevOwnerAttempt.removed, false, 'Previous owner must no longer have owner privileges')

  // New owner has full owner privileges (can remove collabUserB and transfer back)
  const newOwnerRem = await removeWorkspaceCollaborator(collabUserA, wsId, collabUserB.uid, mockDb)
  assert.equal(newOwnerRem.removed, true, 'New owner must be able to manage collaborators')
}

// 6. Verify CollaboratorsModal UI (three-dot menu, confirmation dialogs, no direct Remove button) & Firestore rules
const appSrc = fs.readFileSync(path.resolve('src/renderer/App.tsx'), 'utf8')
const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8')

assert.match(appSrc, /collab-menu-btn/)
assert.match(appSrc, /collab-action-menu/)
assert.match(appSrc, /Transfer ownership/)
assert.match(appSrc, /Remove user/)
assert.doesNotMatch(appSrc, /collab-remove-btn/)
assert.match(appSrc, /transferWorkspaceOwnership\(firebaseUser, workspace\.id, collaborator\.user_id\)/)
assert.match(appSrc, /removeWorkspaceCollaborator\(firebaseUser, workspace\.id, collaborator\.user_id\)/)
assert.match(rulesSrc, /request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\['ws_owner_id', 'ws_users_ids', 'ws_at_updated'\]\)/)

console.log('ALL COLLABORATOR MANAGEMENT & OWNERSHIP TRANSFER TESTS PASSED (MOCKED)')
