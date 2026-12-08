import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const dcSrc = readFileSync(resolve('src/renderer/DownloadsCenter.tsx'), 'utf8')
const ipcSrc = readFileSync(resolve('src/main/ipc.ts'), 'utf8')
const preloadSrc = readFileSync(resolve('src/preload/index.ts'), 'utf8')
const overlaySrc = readFileSync(resolve('src/renderer/OverlayApp.tsx'), 'utf8')
const appSrc = readFileSync(resolve('src/renderer/App.tsx'), 'utf8')

// 1. DownloadsCenter only marks completed downloads with a valid path as draggable
assert.match(dcSrc, /const isDraggable = isCompleted && Boolean\(item\.path\)/)
assert.match(dcSrc, /draggable=\{isDraggable\}/)
assert.match(dcSrc, /if \(!isDraggable \|\| !onStartDrag\)/)
assert.match(dcSrc, /onStartDrag\(item\.id\)/)

// 2. Preload exposes controlled drag trigger without arbitrary filesystem access
assert.match(preloadSrc, /startDownloadDrag:\s*\(id\)\s*=>\s*ipcRenderer\.send\('hub:start-download-drag',\s*id\)/)
assert.doesNotMatch(preloadSrc, /readFile|fs\./)

// 3. Main process enforces sender trust, current-user download scoping, completed status, and file existence
assert.match(ipcSrc, /ipcMain\.on\('hub:start-download-drag'/)
assert.match(ipcSrc, /accounts\.getDownloads\(\)\.find\(\(d\) => d\.id === id\.trim\(\)\)/)
assert.match(ipcSrc, /item\.state !== 'completed' \|\| !item\.path \|\| !fs\.existsSync\(item\.path\)/)
assert.match(ipcSrc, /event\.sender\.startDrag\(\{/)

// 4. OverlayApp and App wire onStartDrag
assert.match(overlaySrc, /onStartDrag=\{\(id\) => window\.socialHub\.startDownloadDrag\?\.\(id\)\}/)
assert.match(appSrc, /onStartDrag=\{\(id\) => window\.socialHub\.startDownloadDrag\?\.\(id\)\}/)

console.log('ALL DOWNLOADS CENTER DRAG-AND-DROP TESTS PASSED (STATIC)')
