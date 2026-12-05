import {
  app,
  BrowserWindow,
  nativeTheme,
  shell
} from 'electron'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { TITLEBAR_HEIGHT } from '../shared/layout'
import { AccountManager } from './account-manager'
import { registerIpc } from './ipc'
import { HubNotifications } from './notifications'
import { HubTray } from './tray'
import type { DownloadUpdate, HubState } from './types'
import { ViewManager } from './view-manager'
import { PasswordManager } from './password-manager'

const updaterModule = createRequire(import.meta.url)('electron-updater') as typeof import('electron-updater')
const { autoUpdater } = updaterModule

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.social-hub.desktop')
  }
  let window: BrowserWindow | null = null
  let accountManager: AccountManager
  let viewManager: ViewManager | null = null
  let notifications: HubNotifications
  let tray: HubTray
  let quitting = false
  let rendererUrl: string | undefined

  app.on('second-instance', () => {
    if (!window) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })

  const makeState = (): HubState => ({
    workspaces: accountManager.listWorkspaces(),
    activeWorkspaceId: accountManager.activeWorkspaceId(),
    accounts: viewManager?.listAccounts() ?? [],
    activeAccountId: viewManager?.activeAccountId() ?? null,
    preferences: accountManager.preferences(),
    globalDefaultPermissions: accountManager.getGlobalDefaultPermissions()
  })

  const publishState = (): void => {
    const nextState = makeState()
    if (window && !window.isDestroyed()) window.webContents.send('hub:state', nextState)
    const overlayContents = viewManager?.getOverlayWebContents()
    if (overlayContents) overlayContents.send('hub:state', nextState)
    tray?.refresh()
  }

  const publishDownload = (update: DownloadUpdate): void => {
    if (window && !window.isDestroyed()) window.webContents.send('hub:download', update)
    const overlayContents = viewManager?.getOverlayWebContents()
    if (overlayContents) overlayContents.send('hub:download', update)
  }

  const publishNotifications = (): void => {
    const items = accountManager.getNotifications()
    if (window && !window.isDestroyed()) window.webContents.send('hub:notifications', items)
    const overlayContents = viewManager?.getOverlayWebContents()
    if (overlayContents) overlayContents.send('hub:notifications', items)
  }

  const publishDownloads = (): void => {
    const items = accountManager.getDownloads()
    if (window && !window.isDestroyed()) window.webContents.send('hub:downloads', items)
    const overlayContents = viewManager?.getOverlayWebContents()
    if (overlayContents) overlayContents.send('hub:downloads', items)
  }

  function createWindow(): BrowserWindow {
    const saved = accountManager.bounds()
    const created = new BrowserWindow({
      ...saved,
      minWidth: 780,
      minHeight: 540,
      show: false,
      title: 'Social Hub',
      titleBarStyle: 'hidden',
      ...(process.platform !== 'darwin'
        ? {
            titleBarOverlay: {
              color: '#00000000',
              symbolColor: nativeTheme.shouldUseDarkColors ? '#e8ede9' : '#202923',
              height: TITLEBAR_HEIGHT
            }
          }
        : {}),
      icon: path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'resources', 'icon.png'),
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    created.webContents.setWindowOpenHandler(({ url }) => {
      void shell.openExternal(url)
      return { action: 'deny' }
    })
    created.webContents.on('will-navigate', (event, url) => {
      if (rendererUrl && url.startsWith(rendererUrl)) return
      event.preventDefault()
      void shell.openExternal(url)
    })
    created.on('resize', saveBounds)
    created.on('resize', () => {
      const [width, height] = created.getContentSize()
      viewManager?.resizeToContent(width, height)
    })
    created.on('move', saveBounds)
    created.on('close', (event) => {
      if (!quitting) {
        event.preventDefault()
        if (accountManager.preferences().minimizeToTray) created.hide()
        else app.quit()
      }
    })
    created.on('closed', () => {
      if (window === created) window = null
    })
    created.on('ready-to-show', () => created.show())
    created.webContents.on('console-message', (event) => {
      const message = typeof event?.message === 'string' ? event.message : ''
      const level = event?.level
      if (message.startsWith('[FIRESTORE]') || message.startsWith('[AUTH]')) {
        console.log(message)
      } else if (
        (level === 'error' || level === 'warning') &&
        (message.toLowerCase().includes('firestore') || message.toLowerCase().includes('firebase'))
      ) {
        console.error(`[RENDERER-CONSOLE][ERROR] ${message}`)
      }
    })
    if (process.env.ELECTRON_RENDERER_URL) {
      rendererUrl = process.env.ELECTRON_RENDERER_URL
    } else {
      const page = path.join(__dirname, '../renderer/index.html')
      rendererUrl = pathToFileURL(page).toString()
    }
    return created
  }

  function loadRenderer(target: BrowserWindow): void {
    if (process.env.ELECTRON_RENDERER_URL) void target.loadURL(process.env.ELECTRON_RENDERER_URL)
    else void target.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  function saveBounds(): void {
    if (!window || window.isMinimized() || window.isMaximized()) return
    accountManager.saveBounds(window.getBounds())
  }

  app.whenReady().then(async () => {
    accountManager = new AccountManager()
    nativeTheme.themeSource = accountManager.preferences().theme
    nativeTheme.on('updated', () => {
      if (window && !window.isDestroyed() && process.platform !== 'darwin') {
        try {
          window.setTitleBarOverlay({
            color: '#00000000',
            symbolColor: nativeTheme.shouldUseDarkColors ? '#e8ede9' : '#202923',
            height: TITLEBAR_HEIGHT
          })
        } catch {
          // ignore on platforms without titleBarOverlay
        }
      }
      publishState()
    })
    if (accountManager.preferences().launchAtStartup) {
      app.setLoginItemSettings({ openAtLogin: true })
    }
    window = createWindow()
    notifications = new HubNotifications(
      () => window,
      (accountId) => {
        if (viewManager?.listAccounts().some((account) => account.id === accountId)) {
          viewManager?.activate(accountId)
        }
      }
    )
    const mainWindow = window
    viewManager = new ViewManager(
      mainWindow,
      accountManager,
      notifications,
      publishState,
      publishDownload,
      publishNotifications,
      publishDownloads
    )
    await viewManager.initialize()
    if (rendererUrl) viewManager.setOverlayRendererUrl(rendererUrl)
    const [contentWidth, contentHeight] = mainWindow.getContentSize()
    viewManager.resizeToContent(contentWidth, contentHeight)
    tray = new HubTray(mainWindow, accountManager, viewManager, publishState)
    tray.create()
    const passwordManager = new PasswordManager()
    registerIpc(
      mainWindow,
      accountManager,
      viewManager,
      notifications,
      makeState,
      (preferences) => {
        nativeTheme.themeSource = preferences.theme
        if (window && !window.isDestroyed() && process.platform !== 'darwin') {
          try {
            window.setTitleBarOverlay({
              color: '#00000000',
              symbolColor: nativeTheme.shouldUseDarkColors ? '#e8ede9' : '#202923',
              height: TITLEBAR_HEIGHT
            })
          } catch {
            // ignore on platforms without titleBarOverlay
          }
        }
        if (preferences.doNotDisturb) {
          notifications.dismissAllCalls()
        }
        app.setLoginItemSettings({ openAtLogin: preferences.launchAtStartup })
        publishState()
      },
      rendererUrl,
      process.env.VITE_GOOGLE_OAUTH_CLIENT_ID ?? '',
      process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? '',
      passwordManager
    )
    publishState()
    publishNotifications()
    loadRenderer(mainWindow)
    if (app.isPackaged) {
      autoUpdater.on('error', (error) => console.error('Auto-update error:', error))
      void autoUpdater.checkForUpdatesAndNotify()
    }
    app.on('activate', () => {
      if (window) {
        window.show()
        window.focus()
      } else {
        window = createWindow()
      }
    })
    app.on('before-quit', () => {
      quitting = true
      viewManager?.destroyAllTemporaryViews()
      tray?.destroy()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !accountManager?.preferences().minimizeToTray) app.quit()
  })
}
