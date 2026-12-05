import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app'
import {
  GoogleAuthProvider,
  getAuth,
  signInAnonymously,
  signInWithCredential,
  signOut,
  type Auth,
  type User
} from 'firebase/auth'
import { initializeFirestore, type Firestore } from 'firebase/firestore'
import {
  fetchAndActivate,
  getNumber,
  getRemoteConfig,
  getString,
  type RemoteConfig
} from 'firebase/remote-config'

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyCuQgFfRHGqVa16la1wLYA9xJoXloUgsTc',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'social-hub-32839.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'social-hub-32839',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:782427575896:web:152aaee895175e192adc2d'
}

export const FIREBASE_PROJECT_ID = config.projectId
export const FIREBASE_DATABASE_ID = import.meta.env.VITE_FIREBASE_DATABASE_ID || 'default'

export function getFirebaseConfigError(): string | null {
  const missing = Object.entries(config)
    .filter(([, value]) => !value)
    .map(([key]) => key)
  return missing.length ? `Firebase setup is incomplete. Add these values to .env.local: ${missing.join(', ')}.` : null
}

function getOrInitFirebaseApp(): FirebaseApp {
  const configError = getFirebaseConfigError()
  if (configError) throw new Error(configError)
  return getApps().length ? getApp() : initializeApp(config)
}

export function getFirebaseAuth(): Auth {
  return getAuth(getOrInitFirebaseApp())
}

let dbInstance: Firestore | null = null

export function resetFirebaseFirestoreInstance(): void {
  dbInstance = null
}

export function getFirebaseFirestore(): Firestore {
  if (dbInstance) return dbInstance
  const app = getOrInitFirebaseApp()
  const databaseId = FIREBASE_DATABASE_ID
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true
  console.log(
    `[FIRESTORE][INIT] Project: ${config.projectId} | Database: ${databaseId} | LongPolling: true | NavigatorOnline: ${isOnline}`
  )
  dbInstance = initializeFirestore(
    app,
    {
      experimentalForceLongPolling: true
    },
    databaseId
  )
  return dbInstance
}

export async function loginAnonymously(): Promise<User> {
  const auth = getFirebaseAuth()
  const cred = await signInAnonymously(auth)
  return cred.user
}

export async function loginWithGoogleCredential(idToken: string): Promise<User> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Invalid Google ID token.')
  }
  const auth = getFirebaseAuth()
  const credential = GoogleAuthProvider.credential(idToken)
  const cred = await signInWithCredential(auth, credential)
  return cred.user
}

export async function loginWithGoogle(): Promise<User> {
  const idToken = await window.socialHub.getGoogleAuthToken()
  return loginWithGoogleCredential(idToken)
}

export async function logoutUser(): Promise<void> {
  const auth = getFirebaseAuth()
  await signOut(auth)
}

export const REMOTE_CONFIG_DEFAULTS = {
  rc_int_latest_version: 1,
  rc_str_link_feedback: 'https://www.google.com',
  rc_str_link_pp: 'https://www.google.com',
  rc_str_link_rating: 'https://www.google.com',
  rc_str_link_tnc: 'https://www.google.com',
  rc_str_link_web: 'https://www.google.com'
} as const

export interface RemoteConfigValues {
  rc_int_latest_version: number
  rc_str_link_feedback: string
  rc_str_link_pp: string
  rc_str_link_rating: string
  rc_str_link_tnc: string
  rc_str_link_web: string
}

export function getRemoteConfigDefaults(): RemoteConfigValues {
  return { ...REMOTE_CONFIG_DEFAULTS }
}

function sanitizeRemoteConfigUrl(raw: string, fallback: string): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return fallback
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString()
    }
  } catch {
    // ignore invalid URL and fall back to default
  }
  return fallback
}

let remoteConfigInstance: RemoteConfig | null = null

export function getFirebaseRemoteConfig(): RemoteConfig {
  if (remoteConfigInstance) return remoteConfigInstance
  const rc = getRemoteConfig(getOrInitFirebaseApp())
  rc.defaultConfig = { ...REMOTE_CONFIG_DEFAULTS }
  rc.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 60_000 : 3_600_000
  remoteConfigInstance = rc
  return rc
}

export function readRemoteConfigValues(rc: RemoteConfig): RemoteConfigValues {
  const latestVersion = getNumber(rc, 'rc_int_latest_version')
  return {
    rc_int_latest_version:
      Number.isFinite(latestVersion) && latestVersion > 0
        ? Math.floor(latestVersion)
        : REMOTE_CONFIG_DEFAULTS.rc_int_latest_version,
    rc_str_link_feedback: sanitizeRemoteConfigUrl(
      getString(rc, 'rc_str_link_feedback'),
      REMOTE_CONFIG_DEFAULTS.rc_str_link_feedback
    ),
    rc_str_link_pp: sanitizeRemoteConfigUrl(
      getString(rc, 'rc_str_link_pp'),
      REMOTE_CONFIG_DEFAULTS.rc_str_link_pp
    ),
    rc_str_link_rating: sanitizeRemoteConfigUrl(
      getString(rc, 'rc_str_link_rating'),
      REMOTE_CONFIG_DEFAULTS.rc_str_link_rating
    ),
    rc_str_link_tnc: sanitizeRemoteConfigUrl(
      getString(rc, 'rc_str_link_tnc'),
      REMOTE_CONFIG_DEFAULTS.rc_str_link_tnc
    ),
    rc_str_link_web: sanitizeRemoteConfigUrl(
      getString(rc, 'rc_str_link_web'),
      REMOTE_CONFIG_DEFAULTS.rc_str_link_web
    )
  }
}

export async function fetchAppRemoteConfig(): Promise<RemoteConfigValues> {
  try {
    const rc = getFirebaseRemoteConfig()
    await fetchAndActivate(rc)
    return readRemoteConfigValues(rc)
  } catch (error) {
    console.warn('[REMOTE_CONFIG] Fetch failed, using defaults:', error)
    return getRemoteConfigDefaults()
  }
}

