import { app, BrowserWindow, Notification, shell } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { DownloadUpdate, IncomingCallEvent } from './types'

function escapeToastXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

interface ActiveCall {
  callId: string
  notification?: Notification
  timeoutId: ReturnType<typeof setTimeout>
}

export class HubNotifications {
  private readonly activeCalls = new Map<string, ActiveCall>()
  private monitoringEnabled = true

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly onActivateAccount: (accountId: string) => void
  ) {}

  setMonitoringEnabled(enabled: boolean): void {
    this.monitoringEnabled = enabled
    if (!enabled) {
      this.dismissAllCalls()
      this.broadcastActiveCalls()
    }
  }

  isMonitoringEnabled(): boolean {
    return this.monitoringEnabled
  }

  showIncomingCall(account: { id: string; name: string }, call: IncomingCallEvent): void {
    if (!this.monitoringEnabled) {
      console.log(`[CALL][SUPPRESSED] Monitoring disabled (logged out); ignoring call for account ${account.id}`)
      return
    }
    const existing = this.activeCalls.get(account.id)
    if (existing) {
      if (existing.callId === call.callId) {
        console.log(`[CALL][NOTIF] Duplicate notification suppressed for account ${account.id} (callId: ${call.callId})`)
        return
      }
      console.log(`[CALL][NOTIF] Replacing previous call notification for account ${account.id}`)
      this.dismissIncomingCall(account.id)
    }

    const timeoutId = setTimeout(() => {
      console.log(`[CALL][TIMEOUT] Fallback timeout fired for account ${account.id} (callId: ${call.callId})`)
      this.dismissIncomingCall(account.id, call.callId)
    }, 45000)
    if (timeoutId && typeof timeoutId.unref === 'function') {
      timeoutId.unref()
    }

    let notification: Notification | undefined

    if (Notification.isSupported()) {
      const callTypeLabel = call.callType === 'video' ? 'Incoming Video Call' : 'Incoming Voice Call'
      const title = `${account.name} – ${callTypeLabel}`
      const rawCaller = call.callerName ? call.callerName.trim() : ''
      const isGeneric =
        !rawCaller ||
        /wordmark/i.test(rawCaller) ||
        /\b(voice and video|video and voice|calling is now available|is now available|end-to-end encrypted|whatsapp web|incoming call|incoming voice|incoming video|voice call|video call)\b/i.test(
          rawCaller
        )
      const validCaller = isGeneric ? undefined : rawCaller
      const body = validCaller ? `${validCaller} is calling...` : 'Incoming call...'
      const iconPath = path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'resources', 'icon.png')

      notification = new Notification({
        title,
        body,
        icon: iconPath,
        silent: true
      })

      notification.on('show', () => {
        console.log(`[CALL][SHOW] Native notification successfully shown for account ${account.id} (callId: ${call.callId})`)
      })

      notification.on('failed', (_event, error) => {
        console.error(`[CALL][FAILED] Native notification failed to show for account ${account.id} (callId: ${call.callId}):`, error)
      })

      notification.on('click', () => {
        console.log(`[CALL][CLICK] Native notification clicked for account ${account.id} (callId: ${call.callId})`)
        this.activate(account.id)
        this.dismissIncomingCall(account.id, call.callId)
      })

      notification.on('close', () => {
        console.log(`[CALL][CLOSE] Native notification closed for account ${account.id} (callId: ${call.callId})`)
        const current = this.activeCalls.get(account.id)
        if (current && current.callId === call.callId) {
          clearTimeout(current.timeoutId)
          this.activeCalls.delete(account.id)
          this.broadcastActiveCalls()
        }
      })

      console.log(`[CALL][CREATE] Showing native notification for account ${account.id} (callId: ${call.callId})`)
      if (call.callId.startsWith('ig-call-')) {
        console.log(`[INSTAGRAM-CALL] Native notification displayed for account ${account.id} (callId: ${call.callId})`)
      }
      notification.show()
    } else {
      console.warn('[CALL][NOTIF] Electron Notification.isSupported() returned false!')
    }

    this.activeCalls.set(account.id, {
      callId: call.callId,
      notification,
      timeoutId
    })
    if (call.callId.startsWith('ig-call-')) {
      console.log(`[INSTAGRAM-CALL] Activating sidebar call indicator for account ${account.id} (callId: ${call.callId})`)
    }
    this.broadcastActiveCalls()
  }

  dismissIncomingCall(accountId: string, callId?: string): void {
    const current = this.activeCalls.get(accountId)
    if (!current) return
    if (callId && current.callId !== callId) return

    clearTimeout(current.timeoutId)
    if (current.notification) {
      try {
        current.notification.close()
      } catch {
        // In case notification was already closed
      }
    }
    this.activeCalls.delete(accountId)
    if (current.callId.startsWith('ig-call-')) {
      console.log(`[INSTAGRAM-CALL] Clearing sidebar call indicator for account ${accountId} (callId: ${current.callId})`)
    }
    this.broadcastActiveCalls()
  }

  dismissAllCallsForAccount(accountId: string): void {
    this.dismissIncomingCall(accountId)
  }

  dismissAllCalls(): void {
    for (const accountId of [...this.activeCalls.keys()]) {
      this.dismissIncomingCall(accountId)
    }
  }

  hasActiveCalls(): boolean {
    return this.activeCalls.size > 0
  }

  getActiveCallCount(): number {
    return this.activeCalls.size
  }

  broadcastActiveCalls(): void {
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send('hub:active-call-status', {
        hasActiveCall: this.activeCalls.size > 0,
        count: this.activeCalls.size
      })
    }
  }

  getActiveCall(accountId: string): { callId: string } | undefined {
    const current = this.activeCalls.get(accountId)
    return current ? { callId: current.callId } : undefined
  }

  notifyDownload(update: DownloadUpdate): void {
    if (!this.monitoringEnabled) return
    const label = update.state === 'completed' ? 'Download complete' : 'Download failed'
    const notification = new Notification({
      title: label,
      body: update.state === 'completed' ? update.filename : `${update.filename} could not be downloaded.`,
      silent: false
    })
    notification.on('click', () => {
      if (update.path) shell.showItemInFolder(update.path)
      this.activate(update.accountId)
    })
    notification.show()
  }

  notifyChat(
    account: { id: string; name: string },
    chat: {
      title: string
      body?: string
      platformName?: string
      workspaceId?: string
      workspaceName?: string
      appFaviconFilePath?: string
      senderIconFilePath?: string
    }
  ): void {
    const isInstagram = chat.platformName === 'Instagram'
    if (!this.monitoringEnabled || !Notification.isSupported()) {
      if (isInstagram) {
        console.log(`[INSTAGRAM-DM] Native notification skipped for account ${account.id} (monitoringEnabled: ${this.monitoringEnabled})`)
      }
      return
    }
    const cleanTitle = chat.title.trim()
    if (!cleanTitle) return
    const workspaceName = chat.workspaceName?.trim() || 'Workspace'
    const workspaceId = (chat.workspaceId || 'workspace').replace(/[^a-zA-Z0-9_-]/g, '_')
    const bodyText = chat.body?.trim() || 'New message'
    const platformLabel =
      chat.platformName && chat.platformName !== 'Web' && chat.platformName !== 'Web App'
        ? chat.platformName
        : account.name
    const fallbackIconPath = path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'resources', 'icon.png')
    const primaryIconPath = chat.senderIconFilePath || chat.appFaviconFilePath || fallbackIconPath

    let toastXml: string | undefined
    if (process.platform === 'win32') {
      const appLogoPath = chat.senderIconFilePath || chat.appFaviconFilePath
      const appLogoUri = appLogoPath ? pathToFileURL(appLogoPath).toString() : ''
      const appFaviconUri = chat.appFaviconFilePath ? pathToFileURL(chat.appFaviconFilePath).toString() : ''
      toastXml = `<toast>
        <header id="ws-${escapeToastXml(workspaceId)}" title="${escapeToastXml(workspaceName)}" arguments="ws:${escapeToastXml(workspaceId)}" />
        <visual>
          <binding template="ToastGeneric">
            ${appLogoUri ? `<image placement="appLogoOverride" hint-crop="circle" src="${escapeToastXml(appLogoUri)}" />` : ''}
            <text>${escapeToastXml(cleanTitle)}</text>
            <text>${escapeToastXml(bodyText)}</text>
            ${
              appFaviconUri
                ? `<group><subgroup hint-weight="1"><image src="${escapeToastXml(appFaviconUri)}" hint-removeMargin="true" /></subgroup><subgroup hint-weight="9"><text hint-style="captionSubtle">${escapeToastXml(platformLabel)}</text></subgroup></group>`
                : ''
            }
          </binding>
        </visual>
      </toast>`
    }

    const notification = new Notification({
      title: cleanTitle,
      subtitle: workspaceName,
      body: bodyText,
      icon: primaryIconPath,
      toastXml,
      silent: false
    })
    notification.on('click', () => {
      this.activate(account.id)
    })
    if (isInstagram) {
      console.log(`[INSTAGRAM-DM] Native notification displayed for account ${account.id}`)
    }
    notification.show()
  }

  focusAccount(accountId: string): void {
    this.activate(accountId)
  }

  private activate(accountId: string): void {
    const window = this.getWindow()
    if (window) {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    }
    app.focus({ steal: true })
    this.onActivateAccount(accountId)
  }
}
