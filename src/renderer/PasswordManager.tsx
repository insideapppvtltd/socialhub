import { useEffect, useMemo, useState, useCallback, useRef, type CSSProperties } from 'react'
import {
  Check,
  Copy,
  KeyRound,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X
} from 'lucide-react'
import type { User } from 'firebase/auth'
import type { Workspace } from '../main/types'
import type { CredentialSummary } from '../preload'
import { syncWorkspacePasswords, WORKSPACES_COLLECTION, type FirestoreWorkspaceDocument } from './firebase-workspaces'
import { getFirebaseFirestore } from './firebase'
import { doc, getDoc } from 'firebase/firestore'

interface PasswordManagerProps {
  user: User | null
  workspaces: Workspace[]
  anchorStyle?: CSSProperties
  onClose: () => void
  showToast: (message: string) => void
}

type CloudSyncState = 'local' | 'syncing' | 'synced' | 'failed'
type WorkspaceSyncState = 'local' | 'syncing' | 'synced' | 'failed'

const SYNC_OP_TIMEOUT_MS = 15000

function withSyncTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out.`)), SYNC_OP_TIMEOUT_MS)
    promise.then(
      (val) => {
        clearTimeout(timer)
        resolve(val)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

export function PasswordManager({ user, workspaces, anchorStyle, onClose, showToast }: PasswordManagerProps) {
  const [credentials, setCredentials] = useState<CredentialSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [editingCred, setEditingCred] = useState<CredentialSummary | null>(null)
  const [editUsername, setEditUsername] = useState('')
  const [editPassword, setEditPassword] = useState('')
  const [copiedUsernameId, setCopiedUsernameId] = useState<string | null>(null)

  // Cloud Sync state: 'local' | 'syncing' | 'synced' | 'failed'
  const [cloudStatus, setCloudStatus] = useState<CloudSyncState>(user ? 'syncing' : 'local')
  const [syncError, setSyncError] = useState<string | null>(null)

  // Workspace-level synchronization states
  const [, setWorkspaceSyncStatuses] = useState<Record<string, WorkspaceSyncState>>({})
  const [, setWorkspaceSyncErrors] = useState<Record<string, string>>({})

  // Synchronization lifecycle guards and stable references
  const mountedRef = useRef(true)
  const isSyncingRef = useRef(false)
  const syncedWorkspacesRef = useRef<Set<string>>(new Set())
  const attemptedWorkspacesRef = useRef<Set<string>>(new Set())

  const userRef = useRef<User | null>(user)
  userRef.current = user
  const showToastRef = useRef(showToast)
  showToastRef.current = showToast
  const workspacesRef = useRef<Workspace[]>(workspaces)
  workspacesRef.current = workspaces

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadCredentials = useCallback(async () => {
    try {
      setLoadError(null)
      const list = await window.socialHub.listCredentials()
      if (mountedRef.current) {
        setCredentials(Array.isArray(list) ? list : [])
      }
    } catch (error) {
      console.error('[PASSWORDS] Failed to load credentials:', error)
      const msg = error instanceof Error ? error.message : 'Could not load credentials.'
      if (mountedRef.current) {
        setLoadError(msg)
        setCredentials([])
      }
      showToastRef.current(msg)
    } finally {
      if (mountedRef.current) {
        setLoading(false)
      }
    }
  }, [])

  // Check whether all existing workspaces have been successfully synced
  // Synchronize credentials across authorized workspaces
  const runCloudSync = useCallback(
    async (force = false, targetWorkspaceId?: string) => {
      const currentUser = userRef.current
      if (!currentUser || !currentUser.uid) {
        if (mountedRef.current) {
          setCloudStatus('local')
          setWorkspaceSyncStatuses({})
        }
        return
      }

      if (isSyncingRef.current) {
        console.log('[PASSWORDS][SYNC] Synchronization already in-flight, skipping duplicate request.')
        return
      }

      isSyncingRef.current = true
      try {
        if (mountedRef.current) {
          setCloudStatus('syncing')
          setSyncError(null)
        }

        const currentWorkspaces = workspacesRef.current
        const workspacesToSync = targetWorkspaceId
          ? currentWorkspaces.filter((w) => w.id === targetWorkspaceId)
          : currentWorkspaces

        // Mark workspaces in progress
        if (mountedRef.current) {
          setWorkspaceSyncStatuses((prev) => {
            const next = { ...prev }
            for (const ws of workspacesToSync) {
              next[ws.id] = 'syncing'
            }
            return next
          })
        }

        const db = getFirebaseFirestore()
        let hasAnyError = false
        let lastErrorMessage = ''

        for (const ws of workspacesToSync) {
          attemptedWorkspacesRef.current.add(ws.id)
          try {
            // If already verified synced and not forced, skip redundant sync
            if (!force && syncedWorkspacesRef.current.has(ws.id)) {
              if (mountedRef.current) {
                setWorkspaceSyncStatuses((prev) => ({ ...prev, [ws.id]: 'synced' }))
              }
              continue
            }

            console.log(
              `[PASSWORDS][SYNC][START] Project: social-hub-32839 | UID: ${currentUser.uid} | Workspace: ${ws.id}`
            )
            const wsDocRef = doc(db, WORKSPACES_COLLECTION, ws.id)
            const wsSnap = await withSyncTimeout(getDoc(wsDocRef), `Fetch workspace ${ws.id}`)
            let remotePasswords: any[] = []
            if (wsSnap.exists()) {
              const wsData = wsSnap.data() as FirestoreWorkspaceDocument
              remotePasswords = Array.isArray(wsData.ws_passwords) ? wsData.ws_passwords : []
            } else {
              if (mountedRef.current) {
                setWorkspaceSyncStatuses((prev) => ({ ...prev, [ws.id]: 'failed' }))
                setWorkspaceSyncErrors((prev) => ({
                  ...prev,
                  [ws.id]: 'Workspace document does not exist in Firestore'
                }))
              }
              hasAnyError = true
              lastErrorMessage = `Workspace ${ws.id} document not found`
              continue
            }

            // Sync with local store in main process (handles plaintext and migration of legacy records)
            const syncResult = await withSyncTimeout(
              window.socialHub.syncWorkspaceCredentialsWithCloud(ws.id, remotePasswords),
              `Local password sync ${ws.id}`
            )

            // Only write to Firestore if remote records actually need updating
            if (syncResult && Array.isArray(syncResult.mergedRecords)) {
              if (syncResult.remoteUpdated) {
                const writeResult = await withSyncTimeout(
                  syncWorkspacePasswords(currentUser, ws.id, syncResult.mergedRecords, db),
                  `Upload passwords ${ws.id}`
                )
                if (writeResult.synced) {
                  syncedWorkspacesRef.current.add(ws.id)
                  if (mountedRef.current) {
                    setWorkspaceSyncStatuses((prev) => ({ ...prev, [ws.id]: 'synced' }))
                    setWorkspaceSyncErrors((prev) => {
                      const next = { ...prev }
                      delete next[ws.id]
                      return next
                    })
                  }
                  console.log(
                    `[PASSWORDS][SYNC][SUCCESS] Workspace: ${ws.id} successfully verified with ${syncResult.mergedRecords.length} records.`
                  )
                } else {
                  if (mountedRef.current) {
                    setWorkspaceSyncStatuses((prev) => ({ ...prev, [ws.id]: 'failed' }))
                    setWorkspaceSyncErrors((prev) => ({ ...prev, [ws.id]: writeResult.reason }))
                  }
                  hasAnyError = true
                  lastErrorMessage = writeResult.reason
                  console.error(
                    `[PASSWORDS][SYNC][FAIL] Workspace: ${ws.id} write failed: ${writeResult.reason}`
                  )
                }
              } else {
                // Remote records already identical in Firestore; skip redundant network write
                syncedWorkspacesRef.current.add(ws.id)
                if (mountedRef.current) {
                  setWorkspaceSyncStatuses((prev) => ({ ...prev, [ws.id]: 'synced' }))
                  setWorkspaceSyncErrors((prev) => {
                    const next = { ...prev }
                    delete next[ws.id]
                    return next
                  })
                }
                console.log(
                  `[PASSWORDS][SYNC][UP_TO_DATE] Workspace: ${ws.id} already in sync (${syncResult.mergedRecords.length} records). Skipping redundant Firestore write.`
                )
              }
            } else {
              syncedWorkspacesRef.current.add(ws.id)
              if (mountedRef.current) {
                setWorkspaceSyncStatuses((prev) => ({ ...prev, [ws.id]: 'synced' }))
              }
            }
          } catch (wsErr) {
            const msg = wsErr instanceof Error ? wsErr.message : 'Workspace sync failed'
            if (mountedRef.current) {
              setWorkspaceSyncStatuses((prev) => ({ ...prev, [ws.id]: 'failed' }))
              setWorkspaceSyncErrors((prev) => ({ ...prev, [ws.id]: msg }))
            }
            hasAnyError = true
            lastErrorMessage = msg
            console.error(`[PASSWORDS][SYNC][ERROR] Workspace ${ws.id} sync error:`, wsErr)
          }
        }

        await loadCredentials()

        if (mountedRef.current) {
          if (hasAnyError) {
            setSyncError(lastErrorMessage)
            setCloudStatus('failed')
          } else {
            setSyncError(null)
            setCloudStatus('synced')
          }
        }
      } catch (err) {
        console.error('[PASSWORDS][SYNC] Cloud synchronization error:', err)
        const msg = err instanceof Error ? err.message : 'Cloud synchronization failed.'
        if (mountedRef.current) {
          setSyncError(msg)
          setCloudStatus('failed')
        }
      } finally {
        isSyncingRef.current = false
      }
    },
    [loadCredentials]
  )

  // Re-sync on network connectivity return
  useEffect(() => {
    const handleOnline = () => {
      console.log('[PASSWORDS] Network online event received. Retrying sync...')
      if (userRef.current && userRef.current.uid) {
        void runCloudSync(true)
      }
    }
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [runCloudSync])

  // Initialize and load credentials on mount and when user changes
  useEffect(() => {
    syncedWorkspacesRef.current.clear()
    attemptedWorkspacesRef.current.clear()

    void loadCredentials()
    if (user && user.uid) {
      void runCloudSync(true)
    } else {
      setCloudStatus('local')
      setWorkspaceSyncStatuses({})
    }

    let offUpdate: (() => void) | undefined
    try {
      if (typeof window.socialHub?.onPasswordsUpdated === 'function') {
        offUpdate = window.socialHub.onPasswordsUpdated((payload) => {
          if (mountedRef.current) {
            void loadCredentials()
            if (payload?.source === 'cloud-sync') return
            if (userRef.current && userRef.current.uid) {
              if (payload?.workspaceId) {
                syncedWorkspacesRef.current.delete(payload.workspaceId)
                attemptedWorkspacesRef.current.delete(payload.workspaceId)
              }
              void runCloudSync(false, payload?.workspaceId)
            }
          }
        })
      }
    } catch (e) {
      console.warn('[PASSWORDS] Could not subscribe to password updates:', e)
    }

    return () => {
      offUpdate?.()
    }
  }, [user?.uid, runCloudSync, loadCredentials])

  // Synchronize newly added or switched workspaces
  useEffect(() => {
    if (!user || !user.uid) return
    const unsynced = workspaces.filter(
      (ws) => !syncedWorkspacesRef.current.has(ws.id) && !attemptedWorkspacesRef.current.has(ws.id)
    )
    if (unsynced.length > 0 && !isSyncingRef.current) {
      void runCloudSync(false)
    }
  }, [workspaces, user?.uid, runCloudSync])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingCred) {
          setEditingCred(null)
        } else {
          onClose()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [editingCred, onClose])

  // Filtered credentials based on search
  const filteredCredentials = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return credentials
    return credentials.filter(
      (c) =>
        (c.workspaceName || '').toLowerCase().includes(q) ||
        (c.accountName || '').toLowerCase().includes(q) ||
        (c.origin || '').toLowerCase().includes(q) ||
        (c.username || '').toLowerCase().includes(q)
    )
  }, [credentials, searchQuery])

  // Hierarchical grouping: Workspace -> Account -> Website
  const hierarchy = useMemo(() => {
    type SiteGroup = { origin: string; items: CredentialSummary[] }
    type AccountGroup = { accountId: string; accountName: string; accountAppId?: string; sites: SiteGroup[] }
    type WorkspaceGroup = { workspaceId: string; workspaceName: string; accounts: AccountGroup[] }

    const wsMap = new Map<string, WorkspaceGroup>()

    for (const cred of filteredCredentials) {
      const wsId = cred.workspaceId || 'default-ws'
      const wsName = cred.workspaceName || 'Workspace'
      if (!wsMap.has(wsId)) {
        wsMap.set(wsId, {
          workspaceId: wsId,
          workspaceName: wsName,
          accounts: []
        })
      }
      const wsGroup = wsMap.get(wsId)!

      const accId = cred.accountId || 'default-acc'
      const accName = cred.accountName || 'Account'
      let accGroup = wsGroup.accounts.find((a) => a.accountId === accId)
      if (!accGroup) {
        accGroup = {
          accountId: accId,
          accountName: accName,
          accountAppId: cred.accountAppId,
          sites: []
        }
        wsGroup.accounts.push(accGroup)
      }

      const orig = cred.origin || 'unknown'
      let siteGroup = accGroup.sites.find((s) => s.origin === orig)
      if (!siteGroup) {
        siteGroup = { origin: orig, items: [] }
        accGroup.sites.push(siteGroup)
      }

      siteGroup.items.push(cred)
    }

    return Array.from(wsMap.values())
  }, [filteredCredentials])

  // Copy username
  const handleCopyUsername = async (cred: CredentialSummary) => {
    try {
      await navigator.clipboard.writeText(cred.username)
      setCopiedUsernameId(cred.id)
      showToast('Username copied to clipboard.')
      setTimeout(() => setCopiedUsernameId(null), 2000)
    } catch {
      showToast('Could not copy username.')
    }
  }

  // Open edit modal
  const handleStartEdit = (cred: CredentialSummary) => {
    setEditingCred(cred)
    setEditUsername(cred.username)
    setEditPassword('')
  }

  // Save edit
  const handleSaveEdit = async () => {
    if (!editingCred) return
    try {
      await window.socialHub.updateCredential({
        id: editingCred.id,
        username: editUsername,
        password: editPassword.trim() ? editPassword : undefined
      })
      showToast('Credential updated.')
      setEditingCred(null)
      await loadCredentials()

      // If user is authenticated, sync the updated credential to Firestore
      if (user && editingCred.workspaceId) {
        const encryptedRecord = await window.socialHub.encryptCredentialForCloud(editingCred.id)
        if (encryptedRecord) {
          const db = getFirebaseFirestore()
          const wsDocRef = doc(db, WORKSPACES_COLLECTION, editingCred.workspaceId)
          const wsSnap = await getDoc(wsDocRef)
          if (wsSnap.exists()) {
            const wsData = wsSnap.data() as FirestoreWorkspaceDocument
            const existingList = Array.isArray(wsData.ws_passwords) ? [...wsData.ws_passwords] : []
            const idx = existingList.findIndex(
              (p) => (p.pass_id || p.cred_id || p.credential_id || (p as any).credentialId) === editingCred.id
            )
            if (idx >= 0) {
              existingList[idx] = encryptedRecord
            } else {
              existingList.push(encryptedRecord)
            }
            const writeResult = await syncWorkspacePasswords(user, editingCred.workspaceId, existingList, db)
            if (writeResult.synced) {
              setWorkspaceSyncStatuses((prev) => ({ ...prev, [editingCred.workspaceId]: 'synced' }))
            } else {
              setWorkspaceSyncStatuses((prev) => ({ ...prev, [editingCred.workspaceId]: 'failed' }))
              setWorkspaceSyncErrors((prev) => ({ ...prev, [editingCred.workspaceId]: writeResult.reason }))
            }
          }
        }
      }
    } catch (error) {
      console.error('[PASSWORDS] Failed to update credential:', error)
      showToast('Could not update credential.')
    }
  }

  // Delete credential
  const handleDelete = async (cred: CredentialSummary) => {
    if (!window.confirm('Are you sure you want to delete this saved password?')) {
      return
    }
    try {
      await window.socialHub.deleteCredential(cred.id)
      showToast('Password deleted.')
      await loadCredentials()

      // If user is authenticated, remove from Firestore ws_passwords
      if (user && cred.workspaceId) {
        try {
          const db = getFirebaseFirestore()
          const wsDocRef = doc(db, WORKSPACES_COLLECTION, cred.workspaceId)
          const wsSnap = await getDoc(wsDocRef)
          if (wsSnap.exists()) {
            const wsData = wsSnap.data() as FirestoreWorkspaceDocument
            const existingList = Array.isArray(wsData.ws_passwords) ? wsData.ws_passwords : []
            const filtered = existingList.filter(
              (p) => (p.pass_id || p.cred_id || p.credential_id || (p as any).credentialId) !== cred.id
            )
            const writeResult = await syncWorkspacePasswords(user, cred.workspaceId, filtered, db)
            if (writeResult.synced) {
              setWorkspaceSyncStatuses((prev) => ({ ...prev, [cred.workspaceId]: 'synced' }))
            }
          }
        } catch (cloudErr) {
          console.warn('[PASSWORDS] Failed to remove credential from cloud:', cloudErr)
        }
      }
    } catch (error) {
      console.error('[PASSWORDS] Failed to delete credential:', error)
      showToast('Could not delete password.')
    }
  }

  const editModal = editingCred ? (
    <div className="hub-dialog-backdrop" onClick={() => setEditingCred(null)}>
      <div className="hub-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Edit Credential">
        <div className="hub-dialog-header">
          <h3>Edit Credential</h3>
          <button
            className="hub-dialog-close"
            onClick={() => setEditingCred(null)}
            title="Cancel"
            aria-label="Cancel"
          >
            <X size={16} />
          </button>
        </div>

        <div className="hub-dialog-body">
          <label className="hub-dialog-field-label">Website Origin</label>
          <input type="text" value={editingCred.origin} disabled className="hub-dialog-input-disabled" />

          <label className="hub-dialog-field-label">Username / Email</label>
          <input
            type="text"
            value={editUsername}
            onChange={(e) => setEditUsername(e.target.value)}
            placeholder="Username or email"
            autoFocus
          />

          <label className="hub-dialog-field-label">Password</label>
          <input
            type="password"
            value={editPassword}
            onChange={(e) => setEditPassword(e.target.value)}
            placeholder="Leave blank to keep current password"
            autoComplete="new-password"
          />
        </div>

        <div className="hub-dialog-actions">
          <button type="button" className="hub-dialog-cancel" onClick={() => setEditingCred(null)}>
            Cancel
          </button>
          <button type="button" className="hub-dialog-submit" onClick={() => void handleSaveEdit()}>
            Save Changes
          </button>
        </div>
      </div>
    </div>
  ) : null

  return (
    <div className="notifications-panel passwords-panel" style={anchorStyle} role="region" aria-label="Password Manager">
      <div className="notifications-header">
        <div className="notifications-title-wrap">
          <h3 className="notifications-title">Passwords</h3>
          <span className="notifications-count-pill">
            {credentials.length} {credentials.length === 1 ? 'saved' : 'saved'}
          </span>
        </div>
        <div className="notifications-actions">
          {!user ? (
            <span className="downloads-status-pill" title="Local machine storage only">
              Local Only
            </span>
          ) : cloudStatus === 'syncing' ? (
            <span className="downloads-status-pill state-progressing">Syncing...</span>
          ) : cloudStatus === 'synced' ? (
            <button
              type="button"
              className="notif-action-btn"
              onClick={() => void runCloudSync(true)}
              title="Cloud Synced — Click to sync now"
              aria-label="Synchronize now"
            >
              <RefreshCw size={13} />
            </button>
          ) : (
            <button
              type="button"
              className="downloads-status-pill state-failed"
              onClick={() => void runCloudSync(true)}
              title={syncError || 'Sync failed. Click to retry.'}
            >
              Retry Sync
            </button>
          )}
          <button
            type="button"
            className="notif-action-btn"
            onClick={onClose}
            title="Close panel"
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="panel-subtoolbar">
        <div className="panel-search-box">
          <Search size={13} className="passwords-search-icon" />
          <input
            type="text"
            className="panel-search-input"
            placeholder="Search by workspace, account, website, username..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="passwords-search-clear"
              onClick={() => setSearchQuery('')}
              title="Clear search"
              aria-label="Clear search"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="notifications-list" role="list">
        {loading ? (
          <div className="notifications-empty">
            <p>Loading saved passwords...</p>
          </div>
        ) : loadError ? (
          <div className="notifications-empty">
            <div className="notifications-empty-icon">
              <KeyRound size={20} />
            </div>
            <h4>Failed to load credentials</h4>
            <p>{loadError}</p>
            <button
              type="button"
              className="dialog-secondary passwords-retry-btn"
              onClick={() => {
                setLoading(true)
                void loadCredentials()
              }}
            >
              Retry
            </button>
          </div>
        ) : credentials.length === 0 ? (
          <div className="notifications-empty">
            <div className="notifications-empty-icon">
              <KeyRound size={20} />
            </div>
            <h4>No saved passwords</h4>
            <p>Credentials saved from your connected apps will appear here.</p>
          </div>
        ) : hierarchy.length === 0 ? (
          <div className="notifications-empty">
            <div className="notifications-empty-icon">
              <Search size={20} />
            </div>
            <h4>No matching credentials</h4>
            <p>No saved passwords match "{searchQuery}".</p>
          </div>
        ) : (
          hierarchy.flatMap((ws) =>
            ws.accounts.flatMap((acc) =>
              acc.sites.flatMap((site) =>
                site.items.map((cred) => (
                  <div key={cred.id} role="listitem" className="downloads-item">
                    <div className="downloads-item-icon">
                      <KeyRound size={15} />
                    </div>
                    <div className="downloads-item-body">
                      <div className="downloads-item-title-row">
                        <strong className="downloads-item-name" title={site.origin}>
                          {site.origin}
                        </strong>
                        <span className="downloads-status-pill">{ws.workspaceName}</span>
                      </div>
                      <div className="downloads-item-meta">
                        <span>{cred.username || 'No username'}</span>
                        <span>•</span>
                        <span>{acc.accountName}</span>
                      </div>
                      <div className="downloads-item-path" style={{ userSelect: 'none' }}>
                        Password: ••••••••••
                      </div>
                    </div>
                    <div className="downloads-item-actions">
                      {cred.username && (
                        <button
                          type="button"
                          className="notif-action-btn"
                          onClick={() => void handleCopyUsername(cred)}
                          title="Copy username"
                          aria-label="Copy username"
                        >
                          {copiedUsernameId === cred.id ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      )}
                      <button
                        type="button"
                        className="notif-action-btn"
                        onClick={() => void handleStartEdit(cred)}
                        title="Edit credential"
                        aria-label="Edit credential"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="notif-action-btn danger"
                        onClick={() => void handleDelete(cred)}
                        title="Delete credential"
                        aria-label="Delete credential"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))
              )
            )
          )
        )}
      </div>

      {editModal}
    </div>
  )
}
