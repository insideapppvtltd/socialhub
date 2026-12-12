import { Capacitor } from '@capacitor/core'
import { FirebaseCrashlytics } from '@capacitor-firebase/crashlytics'
import { isPrimaryRendererContext, trackAnalyticsEvent } from './analytics'

let initialized = false
let crashlyticsEnabled = false

/**
 * Official Firebase Crashlytics is supported on Capacitor Android (and iOS),
 * but is NOT supported on Electron Desktop or standard Web browsers.
 */
export function isCrashlyticsSupportedPlatform(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
}

export function sanitizeCrashMessage(input: unknown, maxLen = 256): string {
  const raw = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input ?? 'Unknown error')
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/([?&](?:token|key|secret|password|code|auth)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/([A-Za-z]:\\Users\\)[^\\/\s]+/g, '$1[USER]')
    .replace(/(\/(?:Users|home)\/)[^/\s]+/g, '$1[USER]')
    .slice(0, maxLen)
}

export async function recordAppException(source: string, error: unknown): Promise<void> {
  const err = error instanceof Error ? error : new Error(sanitizeCrashMessage(error))
  const safeName = sanitizeCrashMessage(err.name || 'Error', 64)
  const safeMessage = sanitizeCrashMessage(err.message || 'Unknown error', 256)
  const safeSource = sanitizeCrashMessage(source, 64)

  if (isCrashlyticsSupportedPlatform()) {
    try {
      await FirebaseCrashlytics.log({ message: `[${safeSource}] ${safeName}` })
      await FirebaseCrashlytics.recordException({ message: `${safeName}: ${safeMessage}` })
    } catch (crashErr) {
      console.warn('[CRASHLYTICS] Failed to record exception:', crashErr)
    }
    return
  }

  // Electron desktop / web fallback: sanitize and forward to main-process local log + non-sensitive analytics event.
  try {
    window.socialHub?.reportRendererError?.({
      source: safeSource,
      name: safeName,
      message: safeMessage,
      stack: err.stack ? sanitizeCrashMessage(err.stack, 1000) : undefined
    })
  } catch {
    // ignore IPC error during crash handling
  }

  void trackAnalyticsEvent('non_fatal_error', {
    source: safeSource,
    error_name: safeName
  })
}

export async function initCrashReporting(): Promise<boolean> {
  if (initialized) return crashlyticsEnabled
  initialized = true

  if (isCrashlyticsSupportedPlatform()) {
    try {
      await FirebaseCrashlytics.setEnabled({ enabled: true })
      crashlyticsEnabled = true
    } catch (err) {
      console.warn('[CRASHLYTICS] Initialization failed:', err)
      crashlyticsEnabled = false
    }
  }

  if (typeof window !== 'undefined' && isPrimaryRendererContext()) {
    window.addEventListener('error', (event) => {
      void recordAppException('renderer:error', event.error || event.message)
    })
    window.addEventListener('unhandledrejection', (event) => {
      void recordAppException('renderer:unhandledrejection', event.reason)
    })
  }

  return crashlyticsEnabled
}

/**
 * Test-only helper for verifying Android Crashlytics delivery in development builds.
 * Refuses to execute in production/release builds.
 */
export async function triggerDevTestCrash(): Promise<boolean> {
  if (!import.meta.env.DEV) {
    console.warn('[CRASHLYTICS] Test crash is disabled in release builds.')
    return false
  }
  if (!isCrashlyticsSupportedPlatform()) {
    console.warn('[CRASHLYTICS] Native Crashlytics test crash is only supported on Android.')
    return false
  }
  await FirebaseCrashlytics.log({ message: 'Controlled DEV test crash verification' })
  await FirebaseCrashlytics.crash({ message: 'Social HUB Android Crashlytics test crash' })
  return true
}

export function resetCrashReportingForTest(): void {
  initialized = false
  crashlyticsEnabled = false
}
