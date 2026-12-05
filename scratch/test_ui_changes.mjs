import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/App.tsx'), 'utf8')
const overlaySrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/OverlayApp.tsx'), 'utf8')
const permissionsSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/PermissionsPanel.tsx'), 'utf8')
const passwordSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/PasswordManager.tsx'), 'utf8')
const viewManagerSrc = fs.readFileSync(path.resolve(__dirname, '../src/main/view-manager.ts'), 'utf8')
const cssSrc = fs.readFileSync(path.resolve(__dirname, '../src/renderer/styles.css'), 'utf8')

// 1. Add Workspace placeholder & generic Apps heading & sidebar branding
assert.match(appSrc, /placeholder="e\.g\. Personal, Work, College"/)
assert.match(appSrc, /<div className="section-heading">\s*<span>Apps<\/span>/)
assert.match(appSrc, /<span>All your apps, together<\/span>/)

// 2. Separate Passwords and Permissions panels (Notifications panel style), no SecurityCenter or nested tabs
assert.equal(fs.existsSync(path.resolve(__dirname, '../src/renderer/SecurityCenter.tsx')), false, 'SecurityCenter.tsx must be removed')
assert.doesNotMatch(appSrc, /SecurityCenter|security-center/)
assert.doesNotMatch(permissionsSrc, /role="tab"|role="tablist"/)
assert.doesNotMatch(passwordSrc, /role="tab"|role="tablist"/)
assert.match(passwordSrc, /className="notifications-panel passwords-panel"/)
assert.match(permissionsSrc, /className="notifications-panel permissions-panel"/)

// 3. Left sidebar cleaned up: no footer settings/profile/logout/passwords/notifications/downloads/permissions; Private by design at very bottom
const sidebarMatch = appSrc.match(/<aside[\s\S]*?<\/aside>/)
assert.ok(sidebarMatch, 'Sidebar must exist')
const sidebarSrc = sidebarMatch[0]
assert.doesNotMatch(sidebarSrc, /sidebar-footer|Do Not Disturb|Launch at startup|logout-button|passwords-nav-btn|notifications-nav-btn|downloads-nav-btn|permissions-nav-btn/)
assert.doesNotMatch(appSrc, /Every app runs in its own isolated session\./)
assert.match(sidebarSrc, /<\/section>\s*<section className="privacy-card">[\s\S]*?Private by design[\s\S]*?<\/section>\s*<\/aside>/)

// 4. Persistent browser toolbar visible for normal & temporary views (Copy Link, Notifications, Downloads, Permissions), Profile in app-titlebar
assert.match(appSrc, /<header className="app-titlebar">[\s\S]*?app-profile-btn profile-nav-btn/)
assert.match(appSrc, /\{hasWorkspaces && \(\s*<div className="browser-nav-bar" role="toolbar"/)
const toolbarMatch = appSrc.match(/<div className="browser-nav-bar"[\s\S]*?<\/div>\s*\)\}/)
assert.ok(toolbarMatch, 'Toolbar must exist')
const toolbarSrc = toolbarMatch[0]
assert.doesNotMatch(toolbarSrc, /profile-nav-btn/, 'Profile button must NOT be in browser-nav-bar')
assert.match(
  toolbarSrc,
  /browser-nav-copy-btn[\s\S]*?downloads-nav-btn[\s\S]*?permissions-nav-btn[\s\S]*?notifications-nav-btn/
)
assert.match(toolbarSrc, /<Download size=\{14\} \/>[\s\S]*?toolbar-nav-badge downloads-count-badge/)
assert.match(toolbarSrc, /activeCallCount > 0[\s\S]*?sidebar-call-indicator[\s\S]*?PhoneCall/)
assert.match(cssSrc, /\.browser-nav-copy-btn svg \{\s*flex-shrink:\s*0;/)
assert.match(cssSrc, /\.browser-nav-bar \{[\s\S]*?overflow:\s*hidden;/)
assert.match(cssSrc, /\.app-titlebar \{/)
assert.match(cssSrc, /\.app-profile-btn \{/)
assert.match(cssSrc, /\.overlay-panel-fill\.profile-menu \{\s*height:\s*auto\s*!important;/)
assert.doesNotMatch(cssSrc, /^\.notifications-nav-btn\s*\{/m)
assert.doesNotMatch(cssSrc, /^\.permissions-nav-btn\s*\{/m)
assert.doesNotMatch(viewManagerSrc, /type:\s*'download'/)

// 5. Genuine WebContentsView floating overlay (no static screenshot workaround, no hiding active WebContentsView for floating panels)
assert.doesNotMatch(appSrc, /captureActiveViewSnapshot|active-view-snapshot-backdrop/)
assert.doesNotMatch(viewManagerSrc, /captureActiveViewSnapshot/)
assert.match(appSrc, /window\.socialHub\.setSidebarOverlay\(\s*Boolean\(!firebaseUser \|\| state\.workspaces\.length === 0 \|\| dialog \|\| menu \|\| workspaceMenuOpen\)\s*\)/)
assert.match(viewManagerSrc, /openFloatingOverlay/)
assert.match(viewManagerSrc, /closeFloatingOverlay/)
assert.match(viewManagerSrc, /overlay\.setBackgroundColor\('#00000000'\)/)
assert.match(overlaySrc, /panel === 'notifications'/)
assert.match(overlaySrc, /panel === 'downloads'/)
assert.match(overlaySrc, /panel === 'permissions'/)
assert.match(overlaySrc, /panel === 'passwords'/)
assert.match(overlaySrc, /panel === 'profile'/)
assert.match(viewManagerSrc, /resizeFloatingOverlay/)
assert.match(overlaySrc, /resizeFloatingOverlay/)
assert.match(overlaySrc, /panel === 'downloads'[\s\S]*?height:\s*'auto'/)
assert.match(cssSrc, /\.panel-perm-footer\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?bottom:\s*0;/)
assert.match(cssSrc, /\.panel-perm-footer button\s*\{/)
assert.match(viewManagerSrc, /resizeToContent\(width: number, height: number\): void \{\s*this\.resize\(SIDEBAR_WIDTH, TOP_CHROME_HEIGHT/)

console.log('ALL GENUINE FLOATING OVERLAY, TOOLBAR, AND PROFILE MENU TESTS VERIFIED')
