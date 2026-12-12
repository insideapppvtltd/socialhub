import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

const MAX_LOG_BYTES = 256 * 1024

let initialized = false
let resolvedLogDir: string | null = null

/**
 * Redacts potential secrets, tokens, emails, query strings, and local user paths
 * before writing crash metadata to local disk.
 */
export function sanitizeCrashString(input: unknown, maxLen = 500): string {
  const raw = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input ?? '')
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/([?&](?:token|key|secret|password|code|auth)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/([A-Za-z]:\\Users\\)[^\\/\s]+/g, '$1[USER]')
    .replace(/(\/(?:Users|home)\/)[^/\s]+/g, '$1[USER]')
    .slice(0, maxLen)
}

export interface MainCrashRecord {
  timestamp: string
  platform: NodeJS.Platform
  source: string
  name: string
  message: string
  stack?: string
}

export function buildMainCrashRecord(source: string, error: unknown): MainCrashRecord {
  if (error && typeof error === 'object' && !(error instanceof Error)) {
    const obj = error as Record<string, unknown>
    return {
      timestamp: new Date().toISOString(),
      platform: process.platform,
      source: sanitizeCrashString(obj.source || source, 64),
      name: sanitizeCrashString(obj.name || 'Error', 64),
      message: sanitizeCrashString(obj.message || 'Unknown error', 500),
      ...(obj.stack ? { stack: sanitizeCrashString(obj.stack, 1200) } : {})
    }
  }

  const err = error instanceof Error ? error : new Error(String(error ?? 'Unknown error'))
  return {
    timestamp: new Date().toISOString(),
    platform: process.platform,
    source: sanitizeCrashString(source, 64),
    name: sanitizeCrashString(err.name || 'Error', 64),
    message: sanitizeCrashString(err.message || 'Unknown error', 500),
    ...(err.stack ? { stack: sanitizeCrashString(err.stack, 1200) } : {})
  }
}

export function recordMainError(source: string, error: unknown, logDirOverride?: string): void {
  try {
    const dir = logDirOverride || resolvedLogDir || path.join(app.getPath('userData'), 'logs')
    fs.mkdirSync(dir, { recursive: true })
    const logPath = path.join(dir, 'crash-reports.log')
    if (fs.existsSync(logPath)) {
      const stat = fs.statSync(logPath)
      if (stat.size >= MAX_LOG_BYTES) {
        const backupPath = path.join(dir, 'crash-reports.log.old')
        if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath)
        fs.renameSync(logPath, backupPath)
      }
    }
    const record = buildMainCrashRecord(source, error)
    fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8')
  } catch {
    // Never throw from crash logging.
  }
}

/**
 * Registers Electron main-process error capture.
 * Note: Official Firebase Crashlytics does not support Electron/Node.js,
 * so Electron main-process errors are sanitized and logged locally.
 */
export function initMainCrashReporter(options?: {
  logDir?: string
  registerProcessListeners?: boolean
}): void {
  if (options?.logDir) {
    resolvedLogDir = options.logDir
  }
  if (initialized) return
  initialized = true

  if (options?.registerProcessListeners === false) return

  process.on('uncaughtException', (error) => {
    recordMainError('main:uncaughtException', error)
    console.error('[CRASH][MAIN] Uncaught exception:', sanitizeCrashString(error))
  })

  process.on('unhandledRejection', (reason) => {
    recordMainError('main:unhandledRejection', reason)
    console.error('[CRASH][MAIN] Unhandled rejection:', sanitizeCrashString(reason))
  })

  app.on('render-process-gone', (_event, _webContents, details) => {
    if (details.reason === 'clean-exit') return
    recordMainError('main:render-process-gone', new Error(`Renderer gone: ${details.reason} (${details.exitCode})`))
  })
}
