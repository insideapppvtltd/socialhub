import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Bell,
  BellOff,
  CheckCheck,
  Download,
  FileText,
  Globe,
  KeyRound,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  PhoneCall,
  PlayCircle,
  Shield,
  Star,
  Sun,
  Trash2,
  User as UserIcon,
  Video,
  Volume2,
  X
} from 'lucide-react'
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth'
import { DEFAULT_ACCOUNT_PERMISSIONS, type HubDownloadItem, type HubNotificationItem, type HubState, type Preferences } from '../main/types'
import {
  fetchAppRemoteConfig,
  getFirebaseAuth,
  getRemoteConfigDefaults,
  hasValidRemoteConfigCache,
  type RemoteConfigValues
} from './firebase'
import { DownloadsCenter } from './DownloadsCenter'
import { PasswordManager } from './PasswordManager'
import { PermissionsPanel } from './PermissionsPanel'

type OverlayPanelKind = 'notifications' | 'downloads' | 'permissions' | 'passwords' | 'profile'

interface OverlayProfile {
  displayName?: string | null
  email?: string | null
  photoURL?: string | null
  uid?: string
  isAnonymous?: boolean
}

const initialState: HubState = {
  workspaces: [],
  activeWorkspaceId: null,
  accounts: [],
  activeAccountId: null,
  preferences: { doNotDisturb: false, minimizeToTray: true, launchAtStartup: true, theme: 'system', accountSortBy: 'name' },
  globalDefaultPermissions: DEFAULT_ACCOUNT_PERMISSIONS
}

export default function OverlayApp() {
  const [panel, setPanel] = useState<OverlayPanelKind>('notifications')
  const [bounds, setBounds] = useState<{ x: number; y: number; width: number; height: number }>({
    x: 400,
    y: 44,
    width: 360,
    height: 460
  })
  const [profile, setProfile] = useState<OverlayProfile | undefined>(undefined)
  const [state, setState] = useState<HubState>(initialState)
  const [notifications, setNotifications] = useState<HubNotificationItem[]>([])
  const [downloads, setDownloads] = useState<HubDownloadItem[]>([])
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null)
  const [remoteConfig, setRemoteConfig] = useState<RemoteConfigValues>(() => getRemoteConfigDefaults())
  const [toast, setToast] = useState<string | null>(null)
  const [overlaySyncTick, setOverlaySyncTick] = useState(0)
  const overlayRootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    document.documentElement.classList.add('overlay-mode')
    document.body.classList.add('overlay-mode')
    return () => {
      document.documentElement.classList.remove('overlay-mode')
      document.body.classList.remove('overlay-mode')
    }
  }, [])

  useEffect(() => {
    const theme = state.preferences.theme
    if (theme === 'dark' || theme === 'light') {
      document.documentElement.dataset.theme = theme
    } else {
      delete document.documentElement.dataset.theme
    }
  }, [state.preferences.theme])

  useEffect(() => {
    let active = true
    void window.socialHub.getState().then((s) => {
      if (active) setState(s)
    })
    void window.socialHub.getNotifications?.().then((items) => {
      if (active && Array.isArray(items)) setNotifications(items)
    })
    void window.socialHub.getDownloads?.().then((items) => {
      if (active && Array.isArray(items)) setDownloads(items)
    })

    const offState = window.socialHub.onState((s) => setState(s))
    const offNotifications = window.socialHub.onNotifications?.((items) => {
      if (Array.isArray(items)) setNotifications(items)
    })
    const offDownloads = window.socialHub.onDownloads?.((items) => {
      if (Array.isArray(items)) setDownloads(items)
    })
    const offOverlay = window.socialHub.onOverlayPanel?.((payload) => {
      setPanel(payload.panel)
      setBounds(payload.bounds)
      if (payload.profile) setProfile(payload.profile)
      setOverlaySyncTick((n) => n + 1)
    })

    let unsubAuth: (() => void) | undefined
    try {
      const auth = getFirebaseAuth()
      unsubAuth = onAuthStateChanged(auth, (user) => setFirebaseUser(user))
    } catch {
      // ignore if firebase unavailable in test
    }

    void fetchAppRemoteConfig().then((values) => {
      if (active) setRemoteConfig(values)
    })

    return () => {
      active = false
      offState()
      offNotifications?.()
      offDownloads?.()
      offOverlay?.()
      unsubAuth?.()
    }
  }, [])

  useEffect(() => {
    if (panel !== 'profile') return
    if (hasValidRemoteConfigCache()) return
    let active = true
    void fetchAppRemoteConfig().then((values) => {
      if (active) setRemoteConfig(values)
    })
    return () => {
      active = false
    }
  }, [panel])

  useEffect(() => {
    if (panel !== 'profile' && panel !== 'downloads') return
    const root = overlayRootRef.current
    if (!root) return
    const syncHeight = () => {
      const card = root.firstElementChild as HTMLElement | null
      if (!card) return
      const measuredHeight = Math.max(card.getBoundingClientRect().height, card.scrollHeight)
      const contentHeight = Math.ceil(measuredHeight) + 8
      void window.socialHub.resizeFloatingOverlay?.({ height: contentHeight })
    }
    const rafId = requestAnimationFrame(syncHeight)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncHeight) : null
    if (observer && root.firstElementChild) observer.observe(root.firstElementChild)
    return () => {
      cancelAnimationFrame(rafId)
      observer?.disconnect()
    }
  }, [panel, downloads.length, overlaySyncTick])

  const showToast = useCallback((message: string) => {
    setToast(message)
    setTimeout(() => setToast((curr) => (curr === message ? null : curr)), 2400)
  }, [])

  const closeOverlay = () => {
    void window.socialHub.closeFloatingOverlay?.()
  }

  const setPreference = async <K extends keyof Preferences>(key: K, value: Preferences[K]) => {
    const preferences = await window.socialHub.updatePreferences({ [key]: value })
    setState((prev) => ({ ...prev, preferences }))
  }

  const unreadNotificationsCount = notifications.filter((n) => !n.read).length
  const displayPhoto = firebaseUser?.photoURL ?? profile?.photoURL ?? null
  const displayName =
    firebaseUser?.displayName ||
    profile?.displayName ||
    (firebaseUser?.isAnonymous || profile?.isAnonymous
      ? 'Anonymous'
      : (firebaseUser?.email || profile?.email)?.split('@')[0] || 'User')
  const displaySub =
    firebaseUser?.isAnonymous || profile?.isAnonymous
      ? `UID: ${(firebaseUser?.uid || profile?.uid || '').slice(0, 8)}...`
      : firebaseUser?.email || profile?.email || ''

  const openProfileLink = (url: string) => {
    closeOverlay()
    void window.socialHub.openExternalUrl?.(url)
  }

  return (
    <div ref={overlayRootRef} className="overlay-root">
      {panel === 'notifications' && (
        <div className="notifications-panel overlay-panel-fill" role="region" aria-label="Notifications Center">
          <div className="notifications-header">
            <div className="notifications-title-wrap">
              <h3 className="notifications-title">Notifications</h3>
              {unreadNotificationsCount > 0 && (
                <span className="notifications-count-pill">
                  {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount} unread
                </span>
              )}
            </div>
            <div className="notifications-actions">
              {notifications.length > 0 && (
                <>
                  {unreadNotificationsCount > 0 && (
                    <button
                      className="notif-action-btn"
                      onClick={() => void window.socialHub.markAllNotificationsRead?.()}
                      title="Mark all as read"
                      aria-label="Mark all as read"
                    >
                      <CheckCheck size={14} />
                    </button>
                  )}
                  <button
                    className="notif-action-btn danger"
                    onClick={() => void window.socialHub.clearNotifications?.()}
                    title="Clear all notifications"
                    aria-label="Clear all notifications"
                  >
                    <Trash2 size={13} />
                  </button>
                </>
              )}
              <button className="notif-action-btn" onClick={closeOverlay} title="Close panel" aria-label="Close">
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="notifications-list" role="list">
            {notifications.length === 0 ? (
              <div className="notifications-empty">
                <div className="notifications-empty-icon">
                  <Bell size={20} />
                </div>
                <h4>No notifications</h4>
                <p>Incoming messages, calls, and downloads will appear here.</p>
              </div>
            ) : (
              notifications.map((notif) => {
                let TypeIcon = MessageSquare
                let iconClass = 'chat'
                if (notif.type === 'call') {
                  TypeIcon = notif.callType === 'video' ? Video : PhoneCall
                  iconClass = 'call'
                } else if (notif.type === 'download') {
                  TypeIcon = Download
                  iconClass = 'download'
                }
                return (
                  <div
                    key={notif.id}
                    role="listitem"
                    tabIndex={0}
                    className={`notification-item ${notif.read ? 'read' : 'unread'}`}
                    onClick={() => {
                      if (!notif.read) void window.socialHub.markNotificationRead?.(notif.id)
                      if (notif.accountId) {
                        void window.socialHub.activateAccount(notif.accountId)
                        closeOverlay()
                      }
                    }}
                  >
                    <div className={`notif-type-icon ${iconClass}`}>
                      <TypeIcon size={14} />
                    </div>
                    <div className="notif-content">
                      <div className="notif-meta-row">
                        <span className="notif-origin">{notif.accountName}</span>
                        <span className="notif-time">
                          {new Date(notif.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      <strong className="notif-title">{notif.title}</strong>
                      {notif.body && <span className="notif-body">{notif.body}</span>}
                    </div>
                    <div className="notif-item-actions">
                      {!notif.read && <span className="notif-unread-dot" title="Unread" />}
                      <button
                        className="notif-dismiss-btn"
                        onClick={(e) => {
                          e.stopPropagation()
                          void window.socialHub.removeNotification?.(notif.id)
                        }}
                        title="Remove notification"
                        aria-label="Remove notification"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>
      )}

      {panel === 'downloads' && (
        <DownloadsCenter
          downloads={downloads}
          anchorStyle={{ position: 'static', width: '100%', height: 'auto', maxWidth: 'none', maxHeight: '100%' }}
          onOpen={(id) => {
            void window.socialHub.openDownload?.(id)
            closeOverlay()
          }}
          onShowInFolder={(id) => void window.socialHub.showDownloadInFolder?.(id)}
          onRemove={(id) => void window.socialHub.removeDownload?.(id)}
          onClearAll={() => void window.socialHub.clearDownloads?.()}
          onStartDrag={(id) => window.socialHub.startDownloadDrag?.(id)}
          onClose={closeOverlay}
        />
      )}

      {panel === 'permissions' && (
        <PermissionsPanel
          globalDefaults={state.globalDefaultPermissions}
          anchorStyle={{ position: 'static', width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none' }}
          onSave={async (permissions) => {
            await window.socialHub.updateGlobalDefaultPermissions(permissions)
            showToast('Default permissions updated.')
          }}
          onResetDefaults={async () => {
            const reset = await window.socialHub.resetGlobalDefaultPermissions()
            showToast('Default permissions reset to initial values.')
            return reset
          }}
          onClose={closeOverlay}
        />
      )}

      {panel === 'passwords' && (
        <PasswordManager
          user={firebaseUser}
          workspaces={state.workspaces}
          anchorStyle={{ position: 'static', width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none' }}
          onClose={closeOverlay}
          showToast={showToast}
        />
      )}

      {panel === 'profile' && (
        <div
          className="notifications-panel profile-menu overlay-panel-fill"
          role="menu"
          aria-label="Social HUB Profile and Settings"
          data-latest-version={remoteConfig.rc_int_latest_version}
        >
          <div className="profile-menu-section">
            <div className="user-profile-row">
              <div className="user-profile-info" title={displaySub || displayName}>
                <div className="user-profile-avatar">
                  {displayPhoto ? (
                    <img src={displayPhoto} alt="" className="user-profile-img" referrerPolicy="no-referrer" />
                  ) : (
                    <UserIcon size={13} />
                  )}
                </div>
                <div className="user-profile-text">
                  <span className="user-profile-name">{displayName}</span>
                  {displaySub && <span className="user-profile-sub">{displaySub}</span>}
                </div>
              </div>
              <button
                type="button"
                className="logout-button"
                title="Log out of Social HUB"
                aria-label="Log out of Social HUB"
                onClick={() => void window.socialHub.requestMainDialog?.('confirm-logout')}
              >
                <LogOut size={13} />
                <span>Logout</span>
              </button>
            </div>
          </div>

          <div className="profile-menu-section">
            <button
              type="button"
              className="sidebar-nav-item passwords-nav-btn"
              onClick={() => {
                void window.socialHub.openFloatingOverlay?.({
                  panel: 'passwords',
                  bounds: {
                    x: bounds.x + bounds.width - 400,
                    y: bounds.y,
                    width: 400,
                    height: 480
                  },
                  profile
                })
              }}
              aria-haspopup="dialog"
            >
              <span className="nav-item-left">
                <KeyRound size={15} />
                <span>Passwords</span>
              </span>
            </button>

            <button
              type="button"
              className={`dnd-toggle ${state.preferences.doNotDisturb ? 'enabled' : ''}`}
              onClick={() => void setPreference('doNotDisturb', !state.preferences.doNotDisturb)}
            >
              {state.preferences.doNotDisturb ? <BellOff size={16} /> : <Bell size={16} />}
              <span>Do Not Disturb</span>
              <span className={`switch ${state.preferences.doNotDisturb ? 'on' : ''}`} />
            </button>

            <button
              type="button"
              className="startup-row"
              onClick={() => void setPreference('launchAtStartup', !state.preferences.launchAtStartup)}
            >
              <span><Volume2 size={15} /> Launch at startup</span>
              <span className={`switch ${state.preferences.launchAtStartup ? 'on' : ''}`} />
            </button>
          </div>

          <div className="profile-menu-section">
            <button
              type="button"
              className="profile-link-btn"
              onClick={() => openProfileLink(remoteConfig.rc_str_link_feedback)}
            >
              <span className="profile-link-left">
                <MessageSquare size={15} />
                <span>Feedback</span>
              </span>
            </button>
            <button
              type="button"
              className="profile-link-btn"
              onClick={() => openProfileLink(remoteConfig.rc_str_link_pp)}
            >
              <span className="profile-link-left">
                <Shield size={15} />
                <span>Privacy Policy</span>
              </span>
            </button>
            <button
              type="button"
              className="profile-link-btn"
              onClick={() => openProfileLink(remoteConfig.rc_str_link_rating)}
            >
              <span className="profile-link-left">
                <Star size={15} />
                <span>Rate App</span>
              </span>
            </button>
            <button
              type="button"
              className="profile-link-btn"
              onClick={() => openProfileLink(remoteConfig.rc_str_link_tnc)}
            >
              <span className="profile-link-left">
                <FileText size={15} />
                <span>Terms &amp; Conditions</span>
              </span>
            </button>
            <button
              type="button"
              className="profile-link-btn"
              onClick={() => openProfileLink(remoteConfig.rc_str_link_web)}
            >
              <span className="profile-link-left">
                <Globe size={15} />
                <span>Website</span>
              </span>
            </button>
            {remoteConfig.rc_str_youtube_help && (
              <button
                type="button"
                className="profile-link-btn"
                onClick={() => openProfileLink(remoteConfig.rc_str_youtube_help)}
              >
                <span className="profile-link-left">
                  <PlayCircle size={15} />
                  <span>YouTube Tutorial</span>
                </span>
              </button>
            )}
          </div>

          <div className="profile-menu-section">
            <div className="preferences-appearance-row" role="region" aria-label="Appearance settings">
              <span className="appearance-label">Appearance</span>
              <div className="theme-toggle-group" role="radiogroup" aria-label="Theme selection">
                <button
                  type="button"
                  role="radio"
                  aria-checked={state.preferences.theme === 'system'}
                  className={`theme-btn ${state.preferences.theme === 'system' ? 'selected' : ''}`}
                  onClick={() => void setPreference('theme', 'system')}
                  title="System theme"
                >
                  <Monitor size={12} />
                  <span>System</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={state.preferences.theme === 'light'}
                  className={`theme-btn ${state.preferences.theme === 'light' ? 'selected' : ''}`}
                  onClick={() => void setPreference('theme', 'light')}
                  title="Light theme"
                >
                  <Sun size={12} />
                  <span>Light</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={state.preferences.theme === 'dark'}
                  className={`theme-btn ${state.preferences.theme === 'dark' ? 'selected' : ''}`}
                  onClick={() => void setPreference('theme', 'dark')}
                  title="Dark theme"
                >
                  <Moon size={12} />
                  <span>Dark</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}
