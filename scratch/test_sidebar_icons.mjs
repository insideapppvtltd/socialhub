import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const appSrc = readFileSync(resolve('src/renderer/App.tsx'), 'utf8')
const cssSrc = readFileSync(resolve('src/renderer/styles.css'), 'utf8')

// 1. Green online-dot must be completely removed
assert.doesNotMatch(appSrc, /online-dot/)
assert.doesNotMatch(cssSrc, /\.online-dot/)

// 2. Favicon candidate resolution and fallback behavior
assert.match(appSrc, /function getAccountFaviconCandidates\(rawUrl: string\): string\[\]/)
assert.match(appSrc, /google\.com\/s2\/favicons\?domain_url=/)
assert.match(appSrc, /\$\{origin\}\/favicon\.ico/)
assert.match(appSrc, /resolveFavicon\(account\.url\)/)
const ipcSrc = readFileSync(resolve('src/main/ipc.ts'), 'utf8')
assert.match(ipcSrc, /ipcMain\.handle\('hub:resolve-favicon'/)
assert.match(ipcSrc, /nativeImage\.createFromBuffer/)
assert.match(appSrc, /setFaviconIdx\(\(idx\) => idx \+ 1\)/)
assert.match(appSrc, /e\.currentTarget\.naturalWidth === 0/)
assert.match(appSrc, /getInitials\(account\.name\)/)

// 3. CSS styling preserves 36x36 circular container and aspect-ratio-safe favicon
assert.match(cssSrc, /\.avatar\s*\{[\s\S]*?width:\s*36px;[\s\S]*?height:\s*36px;[\s\S]*?border-radius:\s*50%;/)
assert.match(cssSrc, /\.avatar-favicon\s*\{[\s\S]*?overflow:\s*hidden;/)
assert.match(cssSrc, /\.account-favicon-img\s*\{[\s\S]*?object-fit:\s*contain;/)

console.log('ALL SIDEBAR FAVICON & STATUS DOT TESTS PASSED (STATIC)')
