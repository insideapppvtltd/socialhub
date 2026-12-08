import type { CSSProperties } from 'react'
import {
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  FolderOpen,
  Trash2,
  X
} from 'lucide-react'
import type { HubDownloadItem } from '../main/types'

interface DownloadsCenterProps {
  downloads: HubDownloadItem[]
  anchorStyle?: CSSProperties
  onOpen: (id: string) => void
  onShowInFolder: (id: string) => void
  onRemove: (id: string) => void
  onClearAll: () => void
  onStartDrag?: (id: string) => void
  onClose: () => void
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`
}

function formatTimestamp(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    })
  } catch {
    return ''
  }
}

function getFileIcon(filename: string, mimeType?: string) {
  const lower = filename.toLowerCase()
  const mime = (mimeType || '').toLowerCase()
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(lower)) return FileImage
  if (mime.startsWith('video/') || /\.(mp4|mov|webm|mkv|avi)$/i.test(lower)) return FileVideo
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(lower)) return FileAudio
  if (/\.(zip|rar|7z|tar|gz|bz2)$/i.test(lower)) return FileArchive
  if (mime.startsWith('text/') || mime.includes('pdf') || /\.(pdf|docx?|xlsx?|pptx?|txt|csv|md|json)$/i.test(lower)) {
    return FileText
  }
  return File
}

function getStatusLabel(state: HubDownloadItem['state']): string {
  switch (state) {
    case 'completed':
      return 'Completed'
    case 'progressing':
      return 'Downloading'
    case 'cancelled':
      return 'Cancelled'
    case 'failed':
      return 'Failed'
    case 'interrupted':
    default:
      return 'Interrupted'
  }
}

export function DownloadsCenter({
  downloads,
  anchorStyle,
  onOpen,
  onShowInFolder,
  onRemove,
  onClearAll,
  onStartDrag,
  onClose
}: DownloadsCenterProps) {
  const activeCount = downloads.filter((d) => d.state === 'progressing').length
  const clearableCount = downloads.filter((d) => d.state !== 'progressing').length

  return (
    <div className="notifications-panel downloads-panel" style={anchorStyle} role="region" aria-label="Downloads Center">
      <div className="notifications-header">
        <div className="notifications-title-wrap">
          <h3 className="notifications-title">Downloads</h3>
          {downloads.length > 0 && (
            <span className="notifications-count-pill">
              {activeCount > 0 ? `${activeCount} active` : `${downloads.length} ${downloads.length === 1 ? 'item' : 'items'}`}
            </span>
          )}
        </div>
        <div className="notifications-actions">
          {clearableCount > 0 && (
            <button
              className="notif-action-btn danger"
              onClick={onClearAll}
              title="Clear download history (files on disk are kept)"
              aria-label="Clear download history"
            >
              <Trash2 size={13} />
            </button>
          )}
          <button
            className="notif-action-btn"
            onClick={onClose}
            title="Close panel"
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="notifications-list" role="list">
        {downloads.length === 0 ? (
          <div className="notifications-empty">
            <div className="notifications-empty-icon">
              <Download size={20} />
            </div>
            <h4>No downloads yet</h4>
            <p>Files you download from your connected apps will appear here.</p>
          </div>
        ) : (
          downloads.map((item) => {
            const Icon = getFileIcon(item.filename, item.mimeType)
            const isCompleted = item.state === 'completed'
            const isDraggable = isCompleted && Boolean(item.path)
            const isProgressing = item.state === 'progressing'
            const sizeBytes = item.totalBytes > 0 ? item.totalBytes : item.receivedBytes
            const progressPct =
              isProgressing && item.totalBytes > 0
                ? Math.min(100, Math.round((item.receivedBytes / item.totalBytes) * 100))
                : 0

            return (
              <div
                key={item.id}
                role="listitem"
                className={`downloads-item ${isCompleted ? 'clickable' : ''}`}
                draggable={isDraggable}
                title={isDraggable ? 'Click to open or drag into a connected app' : undefined}
                onDragStart={(e) => {
                  if (!isDraggable || !onStartDrag) {
                    e.preventDefault()
                    return
                  }
                  e.preventDefault()
                  onStartDrag(item.id)
                }}
                onClick={() => {
                  if (isCompleted) onOpen(item.id)
                }}
              >
                <div className={`downloads-item-icon state-${item.state}`}>
                  <Icon size={15} />
                </div>

                <div className="downloads-item-body">
                  <div className="downloads-item-title-row">
                    <strong className="downloads-item-name" title={item.filename}>
                      {item.filename}
                    </strong>
                    <span className={`downloads-status-pill state-${item.state}`}>
                      {getStatusLabel(item.state)}
                    </span>
                  </div>

                  {isProgressing && (
                    <div className="downloads-progress-track" aria-label={`Download progress ${progressPct}%`}>
                      <span style={{ width: `${progressPct}%` }} />
                    </div>
                  )}

                  <div className="downloads-item-meta">
                    <span>
                      {isProgressing && item.totalBytes > 0
                        ? `${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes)}`
                        : sizeBytes > 0
                          ? formatBytes(sizeBytes)
                          : 'Unknown size'}
                    </span>
                    <span>•</span>
                    <span>{formatTimestamp(item.completedAt ?? item.startedAt)}</span>
                    {item.platformName && (
                      <>
                        <span>•</span>
                        <span>{item.platformName}</span>
                      </>
                    )}
                  </div>

                  {item.path && (
                    <div className="downloads-item-path" title={item.path}>
                      {item.path}
                    </div>
                  )}
                </div>

                <div className="downloads-item-actions" onClick={(e) => e.stopPropagation()}>
                  {isCompleted && (
                    <>
                      <button
                        className="notif-action-btn"
                        onClick={() => onOpen(item.id)}
                        title="Open file"
                        aria-label={`Open ${item.filename}`}
                      >
                        <ExternalLink size={13} />
                      </button>
                      {item.path && (
                        <button
                          className="notif-action-btn"
                          onClick={() => onShowInFolder(item.id)}
                          title="Show in folder"
                          aria-label={`Show ${item.filename} in folder`}
                        >
                          <FolderOpen size={13} />
                        </button>
                      )}
                    </>
                  )}
                  {!isProgressing && (
                    <button
                      className="notif-action-btn"
                      onClick={() => onRemove(item.id)}
                      title="Remove from history"
                      aria-label={`Remove ${item.filename} from history`}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
