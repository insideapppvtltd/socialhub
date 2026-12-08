import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const vmSrc = readFileSync(resolve('src/main/view-manager.ts'), 'utf8')
const ipcSrc = readFileSync(resolve('src/main/ipc.ts'), 'utf8')
const notifSrc = readFileSync(resolve('src/main/notifications.ts'), 'utf8')
const favSrc = readFileSync(resolve('src/main/favicon.ts'), 'utf8')

// 1. Custom app-name prefix [WP] must be removed and blob sender icons resolved
assert.doesNotMatch(vmSrc, /\[\$\{window\.__socialHubAccountName\}\]/)
assert.match(vmSrc, /resolveIconDataUrl/)
assert.match(vmSrc, /showNative:\s*true/)

// 2. Shared favicon & sender image resolution
assert.match(favSrc, /export async function resolveFaviconForUrl/)
assert.match(favSrc, /export async function resolveImageToTempFile/)
assert.match(ipcSrc, /resolveFaviconForUrl\(account\.url\)/)
assert.match(ipcSrc, /resolveImageToTempFile\(senderIconRaw\)/)
assert.match(ipcSrc, /workspaceName,/)

// 3. Native notification uses workspace name header, clean sender title, sender avatar, and app favicon
assert.match(notifSrc, /<header id="ws-\$\{escapeToastXml\(workspaceId\)\}" title="\$\{escapeToastXml\(workspaceName\)\}"/)
assert.match(notifSrc, /title:\s*cleanTitle/)
assert.match(notifSrc, /subtitle:\s*workspaceName/)
assert.match(notifSrc, /chat\.senderIconFilePath \|\| chat\.appFaviconFilePath/)
assert.match(notifSrc, /appFaviconUri/)
assert.doesNotMatch(notifSrc, /title:\s*`\$\{header\} – \$\{cleanTitle\}`/)

// 4. Incoming call notifications preserved
assert.match(notifSrc, /showIncomingCall\(account:/)

console.log('ALL NATIVE NOTIFICATION WORKSPACE & FAVICON TESTS PASSED (STATIC)')
