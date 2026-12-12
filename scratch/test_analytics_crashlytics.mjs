import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const esbuild = require('esbuild')

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socialhub-analytics-test-'))

try {
  // 1. Test Main Crash Reporter (sanitization + local JSONL write)
  const mainCrashBundle = path.join(tempDir, 'main-crash.cjs')
  await esbuild.build({
    entryPoints: [path.resolve('src/main/crash-reporter.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: mainCrashBundle,
    plugins: [
      {
        name: 'mock-electron-main',
        setup(build) {
          build.onResolve({ filter: /^electron$/ }, () => ({
            path: 'electron',
            namespace: 'mock-electron-main'
          }))
          build.onLoad({ filter: /.*/, namespace: 'mock-electron-main' }, () => ({
            contents: `
              module.exports = {
                app: {
                  getPath: () => ${JSON.stringify(tempDir)},
                  on: () => {}
                }
              };
            `,
            loader: 'js'
          }))
        }
      }
    ]
  })

  const { sanitizeCrashString, recordMainError } = require(mainCrashBundle)
  const sanitized = sanitizeCrashString(
    'Failed Bearer secret-tok-123 for alice@example.com with AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz12345 at C:\\Users\\saura\\secret.txt'
  )
  assert(!sanitized.includes('secret-tok-123'), 'Bearer token must be redacted')
  assert(!sanitized.includes('alice@example.com'), 'Email must be redacted')
  assert(!sanitized.includes('AIzaSyAbCdEf'), 'API key must be redacted')
  assert(!sanitized.includes('\\Users\\saura'), 'Local username path must be redacted')

  recordMainError('test-source', new Error('Token Bearer xyz123 failed'), tempDir)
  const logContent = fs.readFileSync(path.join(tempDir, 'crash-reports.log'), 'utf8').trim()
  const parsedLog = JSON.parse(logContent)
  assert.equal(parsedLog.source, 'test-source')
  assert(!parsedLog.message.includes('xyz123'), 'Persisted main crash log must redact bearer token')

  // 2. Test Renderer Analytics + Crash Reporting (Web/Electron + Android + Overlay + Release guard)
  const state = {
    isNative: false,
    platform: 'web',
    webSupported: true,
    webGetAnalyticsCalls: 0,
    webInitAnalyticsCalls: [],
    webLoggedEvents: [],
    nativeEnabledCalls: 0,
    nativeLoggedEvents: [],
    crashlyticsEnabledCalls: 0,
    crashlyticsLogs: [],
    crashlyticsExceptions: [],
    crashlyticsCrashCalls: 0,
    throwOnNativeInit: false
  }

  globalThis.__TEST_STATE__ = state

  const runScenario = async ({ measurementId, devMode }) => {
    const outFile = path.join(tempDir, `renderer-${measurementId ? 'mid' : 'nomid'}-${devMode ? 'dev' : 'prod'}.cjs`)
    await esbuild.build({
      entryPoints: [path.resolve('src/renderer/crash-reporting.ts'), path.resolve('src/renderer/analytics.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outdir: path.join(tempDir, `out-${measurementId ? 'mid' : 'nomid'}-${devMode ? 'dev' : 'prod'}`),
      define: {
        'import.meta.env.VITE_FIREBASE_MEASUREMENT_ID': JSON.stringify(measurementId),
        'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify('test-api-key'),
        'import.meta.env.VITE_FIREBASE_AUTH_DOMAIN': JSON.stringify('social-hub-32839.firebaseapp.com'),
        'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify('social-hub-32839'),
        'import.meta.env.VITE_FIREBASE_DATABASE_ID': JSON.stringify('default'),
        'import.meta.env.VITE_FIREBASE_APP_ID': JSON.stringify('1:123:web:456'),
        'import.meta.env.DEV': JSON.stringify(devMode)
      },
      plugins: [
        {
          name: 'mock-sdks',
          setup(build) {
            build.onResolve({ filter: /^@capacitor\/core$/ }, () => ({ path: 'cap-core', namespace: 'mock-sdks' }))
            build.onResolve({ filter: /^@capacitor\/preferences$/ }, () => ({ path: 'cap-pref', namespace: 'mock-sdks' }))
            build.onResolve({ filter: /^@capacitor-firebase\/analytics$/ }, () => ({ path: 'cap-ana', namespace: 'mock-sdks' }))
            build.onResolve({ filter: /^@capacitor-firebase\/crashlytics$/ }, () => ({ path: 'cap-crash', namespace: 'mock-sdks' }))
            build.onResolve({ filter: /^firebase\/analytics$/ }, () => ({ path: 'fb-ana', namespace: 'mock-sdks' }))
            build.onResolve({ filter: /^firebase\/app$/ }, () => ({ path: 'fb-app', namespace: 'mock-sdks' }))
            build.onResolve({ filter: /^firebase\/auth$/ }, () => ({ path: 'fb-auth', namespace: 'mock-sdks' }))
            build.onResolve({ filter: /^firebase\/firestore$/ }, () => ({ path: 'fb-fs', namespace: 'mock-sdks' }))
            build.onResolve({ filter: /^firebase\/remote-config$/ }, () => ({ path: 'fb-rc', namespace: 'mock-sdks' }))

            build.onLoad({ filter: /^cap-core$/, namespace: 'mock-sdks' }, () => ({
              contents: `
                module.exports = {
                  Capacitor: {
                    isNativePlatform: () => globalThis.__TEST_STATE__.isNative,
                    getPlatform: () => globalThis.__TEST_STATE__.platform
                  }
                };
              `,
              loader: 'js'
            }))
            build.onLoad({ filter: /^cap-pref$/, namespace: 'mock-sdks' }, () => ({
              contents: `module.exports = { Preferences: { get: async () => ({ value: null }), set: async () => {} } };`,
              loader: 'js'
            }))
            build.onLoad({ filter: /^cap-ana$/, namespace: 'mock-sdks' }, () => ({
              contents: `
                module.exports = {
                  FirebaseAnalytics: {
                    setEnabled: async () => {
                      if (globalThis.__TEST_STATE__.throwOnNativeInit) throw new Error('native init failed');
                      globalThis.__TEST_STATE__.nativeEnabledCalls += 1;
                    },
                    logEvent: async (opts) => {
                      globalThis.__TEST_STATE__.nativeLoggedEvents.push(opts);
                    }
                  }
                };
              `,
              loader: 'js'
            }))
            build.onLoad({ filter: /^cap-crash$/, namespace: 'mock-sdks' }, () => ({
              contents: `
                module.exports = {
                  FirebaseCrashlytics: {
                    setEnabled: async () => {
                      if (globalThis.__TEST_STATE__.throwOnNativeInit) throw new Error('crashlytics init failed');
                      globalThis.__TEST_STATE__.crashlyticsEnabledCalls += 1;
                    },
                    log: async (opts) => { globalThis.__TEST_STATE__.crashlyticsLogs.push(opts.message); },
                    recordException: async (opts) => { globalThis.__TEST_STATE__.crashlyticsExceptions.push(opts.message); },
                    crash: async () => { globalThis.__TEST_STATE__.crashlyticsCrashCalls += 1; }
                  }
                };
              `,
              loader: 'js'
            }))
            build.onLoad({ filter: /^fb-ana$/, namespace: 'mock-sdks' }, () => ({
              contents: `
                module.exports = {
                  isSupported: async () => globalThis.__TEST_STATE__.webSupported,
                  getAnalytics: () => {
                    globalThis.__TEST_STATE__.webGetAnalyticsCalls += 1;
                    return { __mockAnalytics: true };
                  },
                  initializeAnalytics: (_app, options) => {
                    globalThis.__TEST_STATE__.webInitAnalyticsCalls.push(options || {});
                    return { __mockAnalytics: true };
                  },
                  logEvent: (_inst, name, params) => {
                    globalThis.__TEST_STATE__.webLoggedEvents.push({ name, params });
                  }
                };
              `,
              loader: 'js'
            }))
            build.onLoad({ filter: /^fb-app$/, namespace: 'mock-sdks' }, () => ({
              contents: `
                const apps = [];
                module.exports = {
                  getApps: () => apps,
                  getApp: () => apps[0],
                  initializeApp: (c) => { const a = { options: c }; apps.push(a); return a; }
                };
              `,
              loader: 'js'
            }))
            build.onLoad({ filter: /^fb-auth$/, namespace: 'mock-sdks' }, () => ({
              contents: `module.exports = { GoogleAuthProvider: { credential: () => ({}) }, getAuth: () => ({}), signInAnonymously: async () => ({}), signInWithCredential: async () => ({}), signOut: async () => {} };`,
              loader: 'js'
            }))
            build.onLoad({ filter: /^fb-fs$/, namespace: 'mock-sdks' }, () => ({
              contents: `module.exports = { initializeFirestore: () => ({}) };`,
              loader: 'js'
            }))
            build.onLoad({ filter: /^fb-rc$/, namespace: 'mock-sdks' }, () => ({
              contents: `module.exports = { fetchAndActivate: async () => true, getNumber: () => 1, getRemoteConfig: () => ({ settings: {} }), getString: () => '' };`,
              loader: 'js'
            }))
          }
        }
      ]
    })
    const baseDir = path.join(tempDir, `out-${measurementId ? 'mid' : 'nomid'}-${devMode ? 'dev' : 'prod'}`)
    return {
      analytics: require(path.join(baseDir, 'analytics.js')),
      crashReporting: require(path.join(baseDir, 'crash-reporting.js')),
      outFile
    }
  }

  const reportedRendererErrors = []
  globalThis.window = {
    location: { search: '' },
    __electronSocialHub: true,
    addEventListener: () => {},
    socialHub: {
      reportRendererError: (payload) => reportedRendererErrors.push(payload)
    }
  }

  // Case A: Electron production (DEV=false) with valid measurementId — no debug_mode
  const modA = await runScenario({ measurementId: 'G-TEST123456', devMode: false })
  await modA.analytics.initAppAnalytics()
  await modA.analytics.initAppAnalytics()
  assert.equal(state.webGetAnalyticsCalls, 1, 'initAppAnalytics must initialize Web SDK only once')
  assert.equal(state.webInitAnalyticsCalls.length, 0, 'Production build must not call initializeAnalytics with debug_mode')

  await modA.analytics.trackAppStartupOnce()
  await modA.analytics.trackAppStartupOnce()
  const startupProd = state.webLoggedEvents.filter((e) => e.name === 'app_startup')
  assert.equal(startupProd.length, 1, 'app_startup must fire once')
  assert.equal(startupProd[0].params.debug_mode, undefined, 'Production events must not include debug_mode')

  // Sensitive params must be stripped
  await modA.analytics.trackAnalyticsEvent('download_completed', {
    file_ext: modA.analytics.extractSafeFileExtension('private-invoice.pdf'),
    email: 'user@example.com',
    password: '123',
    url: 'https://secret.example.com/file'
  })
  const dlEvent = state.webLoggedEvents.find((e) => e.name === 'download_completed')
  assert.equal(dlEvent.params.file_ext, 'pdf')
  assert.equal(dlEvent.params.email, undefined)
  assert.equal(dlEvent.params.password, undefined)
  assert.equal(dlEvent.params.url, undefined)

  // Case A2: Electron DEV (DEV=true) enables DebugView even when VITE_FIREBASE_MEASUREMENT_ID is empty (dynamic lookup)
  state.webLoggedEvents = []
  state.webInitAnalyticsCalls = []
  const modElectronDev = await runScenario({ measurementId: '', devMode: true })
  const devModeResult = await modElectronDev.analytics.initAppAnalytics()
  assert.equal(devModeResult, 'web-sdk')
  assert.equal(state.webInitAnalyticsCalls.length, 1)
  assert.equal(state.webInitAnalyticsCalls[0].config?.debug_mode, true, 'DEV mode must pass debug_mode: true to initializeAnalytics')
  await modElectronDev.analytics.trackAppStartupOnce()
  const startupDev = state.webLoggedEvents.find((e) => e.name === 'app_startup')
  assert.equal(startupDev.params.debug_mode, true, 'DEV events must include debug_mode: true for DebugView')

  // Case B: Unsupported Web environment disables Analytics gracefully
  state.webSupported = false
  const modUnsupported = await runScenario({ measurementId: 'G-TEST123456', devMode: false })
  modUnsupported.analytics.resetAnalyticsForTest()
  const unsupportedMode = await modUnsupported.analytics.initAppAnalytics()
  assert.equal(unsupportedMode, 'disabled')
  state.webSupported = true

  // Electron crash reporting fallback
  assert.equal(modA.crashReporting.isCrashlyticsSupportedPlatform(), false)
  await modA.crashReporting.recordAppException('renderer:test', new Error('Failed for alice@example.com Bearer tok999'))
  assert.equal(reportedRendererErrors.length, 1)
  assert(!reportedRendererErrors[0].message.includes('alice@example.com'))
  assert(!reportedRendererErrors[0].message.includes('tok999'))
  assert.equal(await modA.crashReporting.triggerDevTestCrash(), false, 'Test crash must be disabled in release mode')
  assert.equal(state.crashlyticsCrashCalls, 0)

  // Overlay context must not initialize or emit events
  modA.analytics.resetAnalyticsForTest()
  globalThis.window.location.search = '?overlay=1'
  const overlayMode = await modA.analytics.initAppAnalytics()
  assert.equal(overlayMode, 'disabled')
  const overlaySent = await modA.analytics.trackAnalyticsEvent('workspace_switched')
  assert.equal(overlaySent, false)
  globalThis.window.location.search = ''

  // Case C: Android Native Analytics + Crashlytics (DEV mode)
  state.isNative = true
  state.platform = 'android'
  const modAndroidDev = await runScenario({ measurementId: '', devMode: true })
  modAndroidDev.analytics.resetAnalyticsForTest()
  modAndroidDev.crashReporting.resetCrashReportingForTest()
  const androidMode = await modAndroidDev.analytics.initAppAnalytics()
  assert.equal(androidMode, 'capacitor-native')
  assert.equal(state.nativeEnabledCalls, 1)
  await modAndroidDev.analytics.trackAnalyticsEvent('login_success', { method: 'google' })
  assert.equal(state.nativeLoggedEvents.length, 1)
  assert.equal(state.nativeLoggedEvents[0].name, 'login_success')

  assert.equal(modAndroidDev.crashReporting.isCrashlyticsSupportedPlatform(), true)
  const crashEnabled = await modAndroidDev.crashReporting.initCrashReporting()
  assert.equal(crashEnabled, true)
  assert.equal(state.crashlyticsEnabledCalls, 1)
  await modAndroidDev.crashReporting.recordAppException('android:test', new Error('Boom for bob@example.com'))
  assert.equal(state.crashlyticsExceptions.length, 1)
  assert(!state.crashlyticsExceptions[0].includes('bob@example.com'))
  await modAndroidDev.crashReporting.triggerDevTestCrash()
  assert.equal(state.crashlyticsCrashCalls, 1)

  // Case D: Android native failure must not throw
  modAndroidDev.analytics.resetAnalyticsForTest()
  modAndroidDev.crashReporting.resetCrashReportingForTest()
  state.throwOnNativeInit = true
  assert.equal(await modAndroidDev.analytics.initAppAnalytics(), 'disabled')
  assert.equal(await modAndroidDev.crashReporting.initCrashReporting(), false)

  console.log('ALL ANALYTICS & CRASHLYTICS TESTS PASSED (MOCKED)')
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}
