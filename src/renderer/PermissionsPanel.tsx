import { useEffect, useState, type CSSProperties } from 'react'
import {
  Bell,
  Camera,
  Clipboard,
  Download,
  MapPin,
  Mic,
  Monitor,
  RotateCcw,
  ShieldCheck,
  X
} from 'lucide-react'
import { DEFAULT_ACCOUNT_PERMISSIONS, type AccountPermissions, type PermissionState } from '../main/types'

interface PermissionsPanelProps {
  globalDefaults: AccountPermissions
  anchorStyle?: CSSProperties
  onSave: (permissions: AccountPermissions) => Promise<void>
  onResetDefaults: () => Promise<AccountPermissions>
  onClose: () => void
}

const PERMISSION_CATEGORIES: Array<{
  key: keyof AccountPermissions
  label: string
  description: string
  icon: typeof ShieldCheck
}> = [
  { key: 'camera', label: 'Camera', description: 'Default camera access for connected apps', icon: Camera },
  { key: 'microphone', label: 'Microphone', description: 'Default microphone access for connected apps', icon: Mic },
  { key: 'notifications', label: 'Notifications', description: 'Default notification permission for connected apps', icon: Bell },
  { key: 'screenShare', label: 'Screen Sharing', description: 'Default screen sharing permission for connected apps', icon: Monitor },
  { key: 'clipboard', label: 'Clipboard Access', description: 'Default clipboard access for connected apps', icon: Clipboard },
  { key: 'geolocation', label: 'Geolocation', description: 'Default physical location permission for connected apps', icon: MapPin },
  { key: 'downloads', label: 'Downloads', description: 'Default file download permission for connected apps', icon: Download }
]

export function PermissionsPanel({
  globalDefaults,
  anchorStyle,
  onSave,
  onResetDefaults,
  onClose
}: PermissionsPanelProps) {
  const [permissions, setPermissions] = useState<AccountPermissions>(() => ({
    ...DEFAULT_ACCOUNT_PERMISSIONS,
    ...globalDefaults
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setPermissions({
      ...DEFAULT_ACCOUNT_PERMISSIONS,
      ...globalDefaults
    })
  }, [globalDefaults])

  const updateKey = (key: keyof AccountPermissions, value: PermissionState) => {
    setPermissions((prev) => ({ ...prev, [key]: value }))
  }

  const handleReset = async () => {
    setError(null)
    try {
      const reset = await onResetDefaults()
      setPermissions({ ...reset })
    } catch {
      setPermissions({ ...DEFAULT_ACCOUNT_PERMISSIONS })
    }
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await onSave(permissions)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save default permissions.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="notifications-panel permissions-panel"
      style={anchorStyle}
      role="region"
      aria-label="Permissions"
      onSubmit={(e) => void handleSubmit(e)}
    >
      <div className="notifications-header">
        <div className="notifications-title-wrap">
          <h3 className="notifications-title">Permissions</h3>
          <span className="notifications-count-pill">Defaults</span>
        </div>
        <div className="notifications-actions">
          <button
            type="button"
            className="notif-action-btn"
            onClick={() => void handleReset()}
            disabled={saving}
            title="Reset to factory defaults"
            aria-label="Reset to defaults"
          >
            <RotateCcw size={13} />
          </button>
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
        <span className="panel-subnote">
          Default permissions for newly created apps. OS privacy settings take precedence.
        </span>
      </div>

      {error && (
        <div className="permissions-error-banner panel-inline-error" role="alert">
          {error}
        </div>
      )}

      <div className="notifications-list" role="list">
        {PERMISSION_CATEGORIES.map((cat) => {
          const Icon = cat.icon
          const state = permissions[cat.key]
          return (
            <div key={cat.key} role="listitem" className="downloads-item panel-perm-item">
              <div className="downloads-item-icon">
                <Icon size={15} />
              </div>
              <div className="downloads-item-body">
                <div className="downloads-item-title-row">
                  <strong className="downloads-item-name">{cat.label}</strong>
                </div>
                <div className="downloads-item-meta">
                  <span>{cat.description}</span>
                </div>
              </div>
              <div className="permission-toggle-group" role="group" aria-label={`${cat.label} default permission`}>
                <button
                  type="button"
                  className={`perm-btn allow ${state === 'allow' ? 'selected' : ''}`}
                  aria-pressed={state === 'allow'}
                  disabled={saving}
                  onClick={() => updateKey(cat.key, 'allow')}
                >
                  Allow
                </button>
                <button
                  type="button"
                  className={`perm-btn block ${state === 'block' ? 'selected' : ''}`}
                  aria-pressed={state === 'block'}
                  disabled={saving}
                  onClick={() => updateKey(cat.key, 'block')}
                >
                  Block
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="panel-perm-footer">
        <button type="button" className="dialog-secondary" onClick={() => void handleReset()} disabled={saving}>
          Reset defaults
        </button>
        <button type="submit" className="dialog-primary" disabled={saving}>
          {saving ? 'Saving...' : 'Save defaults'}
        </button>
      </div>
    </form>
  )
}
