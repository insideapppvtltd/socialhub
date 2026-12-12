import { Capacitor } from '@capacitor/core'
import { FirebaseAnalytics } from '@capacitor-firebase/analytics'
import {
  getAnalytics,
  initializeAnalytics,
  isSupported as isWebAnalyticsSupported,
  logEvent as webLogEvent,
  type Analytics
} from 'firebase/analytics'
import { FIREBASE_MEASUREMENT_ID, getOrInitFirebaseApp } from './firebase'
import { isElectronRuntime } from './platform/hub-bridge'

export type AnalyticsBackendMode = 'capacitor-native' | 'web-sdk' | 'disabled'

export type AnalyticsEventName =
  | 'app_startup'
  | 'login_success'
  | 'workspace_created'
  | 'workspace_switched'
  | 'app_added'
  | 'app_removed'
  | 'download_completed'
  | 'feature_used'
  | 'non_fatal_error'

export type AnalyticsParamValue = string | number | boolean
export type AnalyticsParams = Record<string, AnalyticsParamValue>

const ALLOWED_EVENT_NAMES = new Set<AnalyticsEventName>([
  'app_startup',
  'login_success',
  'workspace_created',
  'workspace_switched',
  'app_added',
  'app_removed',
  'download_completed',
  'feature_used',
  'non_fatal_error'
])

const BLOCKED_PARAM_KEYS = new Set([
  'email',
  'password',
  'pass',
  'token',
  'idtoken',
  'accesstoken',
  'refreshtoken',
  'cookie',
  'cookies',
  'secret',
  'url',
  'uri',
  'file',
  'filename',
  'filepath',
  'path',
  'name',
  'title',
  'uid',
  'userid',
  'user_id',
  'message',
  'preview',
  'body',
  'stack'
])

let initPromise: Promise<AnalyticsBackendMode> | null = null
let activeMode: AnalyticsBackendMode = 'disabled'
let webAnalyticsInstance: Analytics | null = null
let startupTracked = false

/**
 * Overlay windows (?overlay=1) share the same bundle as the primary renderer.
 * Only the primary window initializes Analytics and emits app-level events.
 */
export function isPrimaryRendererContext(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get('overlay') !== '1'
  } catch {
    return true
  }
}

export function isAnalyticsDebugModeEnabled(): boolean {
  return Boolean(import.meta.env.DEV)
}

export function getAnalyticsPlatformLabel(): 'android' | 'electron' | 'web' {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    return 'android'
  }
  if (isElectronRuntime()) {
    return 'electron'
  }
  return 'web'
}

export function sanitizeAnalyticsParams(params?: AnalyticsParams): Record<string, AnalyticsParamValue> {
  if (!params) return {}
  const clean: Record<string, AnalyticsParamValue> = {}
  for (const [rawKey, rawVal] of Object.entries(params)) {
    const key = rawKey.trim().toLowerCase()
    if (!key || BLOCKED_PARAM_KEYS.has(key)) continue
    if (typeof rawVal === 'string') {
      clean[key] = rawVal.trim().slice(0, 64)
    } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      clean[key] = rawVal
    } else if (typeof rawVal === 'boolean') {
      clean[key] = rawVal
    }
  }
  return clean
}

export function extractSafeFileExtension(filename?: string): string {
  const raw = (filename || '').trim()
  const dotIdx = raw.lastIndexOf('.')
  if (dotIdx <= 0 || dotIdx === raw.length - 1) return 'other'
  const ext = raw.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!ext || ext.length > 10) return 'other'
  return ext
}

/**
 * Initialize Firebase Analytics once per primary renderer lifecycle.
 * Safe no-op in overlay windows and unsupported environments.
 */
export async function initAppAnalytics(): Promise<AnalyticsBackendMode> {
  if (!isPrimaryRendererContext()) {
    activeMode = 'disabled'
    return activeMode
  }

  if (initPromise) return initPromise

  initPromise = (async (): Promise<AnalyticsBackendMode> => {
    try {
      if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
        await FirebaseAnalytics.setEnabled({ enabled: true })
        activeMode = 'capacitor-native'
        return activeMode
      }

      if (!FIREBASE_MEASUREMENT_ID) {
        console.info(
          '[ANALYTICS] VITE_FIREBASE_MEASUREMENT_ID is not set in .env.local; attempting dynamic Measurement ID lookup from Firebase.'
        )
      }

      const supported = await isWebAnalyticsSupported().catch((err) => {
        console.warn('[ANALYTICS] isSupported() check threw an error:', err)
        return false
      })
      if (!supported) {
        console.warn('[ANALYTICS] Disabled: Firebase Web Analytics isSupported() returned false in this environment.')
        activeMode = 'disabled'
        return activeMode
      }

      const app = getOrInitFirebaseApp()
      const debugMode = isAnalyticsDebugModeEnabled()
      if (debugMode) {
        try {
          webAnalyticsInstance = initializeAnalytics(app, { config: { debug_mode: true } })
        } catch (initErr) {
          const code = (initErr as { code?: string } | null)?.code || ''
          if (code.includes('already-initialized')) {
            webAnalyticsInstance = getAnalytics(app)
          } else {
            throw initErr
          }
        }
      } else {
        webAnalyticsInstance = getAnalytics(app)
      }
      activeMode = 'web-sdk'
      console.info(
        debugMode
          ? '[ANALYTICS] Initialized Firebase Web Analytics (DebugView enabled for dev session).'
          : '[ANALYTICS] Initialized Firebase Web Analytics.'
      )
      return activeMode
    } catch (err) {
      console.warn('[ANALYTICS] Disabled due to unsupported environment or init failure:', err)
      activeMode = 'disabled'
      webAnalyticsInstance = null
      return activeMode
    }
  })()

  return initPromise
}

export async function trackAnalyticsEvent(
  eventName: AnalyticsEventName,
  params?: AnalyticsParams
): Promise<boolean> {
  if (!isPrimaryRendererContext() || !ALLOWED_EVENT_NAMES.has(eventName)) {
    return false
  }

  const mode = await initAppAnalytics()
  if (mode === 'disabled') return false

  const safeParams = {
    platform: getAnalyticsPlatformLabel(),
    ...sanitizeAnalyticsParams(params)
  }

  try {
    if (mode === 'capacitor-native') {
      await FirebaseAnalytics.logEvent({
        name: eventName,
        params: safeParams
      })
      return true
    }

    if (mode === 'web-sdk' && webAnalyticsInstance) {
      const eventParams = isAnalyticsDebugModeEnabled() ? { ...safeParams, debug_mode: true } : safeParams
      webLogEvent(webAnalyticsInstance, eventName, eventParams)
      return true
    }
  } catch (err) {
    console.warn(`[ANALYTICS] Failed to log event ${eventName}:`, err)
  }
  return false
}

export async function trackAppStartupOnce(): Promise<boolean> {
  if (!isPrimaryRendererContext() || startupTracked) {
    return false
  }
  startupTracked = true
  return trackAnalyticsEvent('app_startup')
}

export function getAnalyticsStateForDiagnostics(): {
  mode: AnalyticsBackendMode
  primaryContext: boolean
  hasMeasurementId: boolean
  debugMode: boolean
  startupTracked: boolean
} {
  return {
    mode: activeMode,
    primaryContext: isPrimaryRendererContext(),
    hasMeasurementId: Boolean(FIREBASE_MEASUREMENT_ID),
    debugMode: isAnalyticsDebugModeEnabled(),
    startupTracked
  }
}

export function resetAnalyticsForTest(): void {
  initPromise = null
  activeMode = 'disabled'
  webAnalyticsInstance = null
  startupTracked = false
}
