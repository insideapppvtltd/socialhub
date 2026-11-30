import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

// Bundle src/preload/instagram.ts with esbuild (mocking electron)
const bundleResult = buildSync({
  entryPoints: [resolve('src/preload/instagram.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['electron']
})

const moduleObj = { exports: {} }
const customRequire = (id) => {
  if (id === 'electron') return { ipcRenderer: { send() {} } }
  return require(id)
}
const fn = new Function('exports', 'require', 'module', bundleResult.outputFiles[0].text)
fn(moduleObj.exports, customRequire, moduleObj)
const { initInstagramNotificationsAndCallDetector } = moduleObj.exports

class MockElement {
  constructor(tagName, ownerDocument, attrs = {}, textContent = '') {
    this.nodeType = 1
    this.tagName = tagName.toUpperCase()
    this.ownerDocument = ownerDocument
    this.attributes = new Map(Object.entries(attrs))
    this.children = []
    this.parentNode = null
    this.style = {}
    this._textContent = textContent
  }
  get textContent() {
    if (this.children.length === 0) return this._textContent
    return this._textContent + this.children.map((c) => c.textContent).join(' ')
  }
  set textContent(v) {
    this._textContent = v
  }
  getAttribute(k) {
    return this.attributes.has(k) ? this.attributes.get(k) : null
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v))
  }
  hasAttribute(k) {
    return this.attributes.has(k)
  }
  appendChild(child) {
    child.parentNode = this
    this.children.push(child)
    return child
  }
  removeChild(child) {
    this.children = this.children.filter((c) => c !== child)
    child.parentNode = null
  }
  contains(node) {
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  matches(selector) {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((sel) => {
        if (sel === 'button') return this.tagName === 'BUTTON'
        if (sel === 'span') return this.tagName === 'SPAN'
        if (sel === 'div') return this.tagName === 'DIV'
        if (sel === 'p') return this.tagName === 'P'
        if (sel === 'strong') return this.tagName === 'STRONG'
        if (sel === 'h1' || sel === 'h2' || sel === 'h3' || sel === 'h4') return this.tagName === sel.toUpperCase()
        if (sel === 'title') return this.tagName === 'TITLE'
        if (sel === 'img[alt]') return this.tagName === 'IMG' && this.hasAttribute('alt')
        if (sel === 'img[src]') return this.tagName === 'IMG' && this.hasAttribute('src')
        if (sel === '[aria-label]') return this.hasAttribute('aria-label')
        if (sel === 'a[href*="/direct/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').includes('/direct/')
        if (sel === '[aria-label*="Direct" i]') return /direct/i.test(this.getAttribute('aria-label') || '')
        if (sel === '[aria-label*="Messages" i]') return /messages/i.test(this.getAttribute('aria-label') || '')
        if (sel === '[aria-label*="Messenger" i]') return /messenger/i.test(this.getAttribute('aria-label') || '')
        if (sel === '[role="list"] [role="button"]') {
          return this.getAttribute('role') === 'button' && this.parentNode?.getAttribute?.('role') === 'list'
        }
        if (sel === '[role="grid"] [role="button"]') {
          return this.getAttribute('role') === 'button' && this.parentNode?.getAttribute?.('role') === 'grid'
        }
        if (sel === '[aria-label*="Chats" i] [role="button"]') {
          return this.getAttribute('role') === 'button' && /chats/i.test(this.parentNode?.getAttribute?.('aria-label') || '')
        }
        if (sel === '[aria-label*="Thread" i] [role="button"]') {
          return this.getAttribute('role') === 'button' && /thread/i.test(this.parentNode?.getAttribute?.('aria-label') || '')
        }
        if (sel === '[aria-label*="Messages" i] [role="button"]') {
          return this.getAttribute('role') === 'button' && /messages/i.test(this.parentNode?.getAttribute?.('aria-label') || '')
        }
        if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog'
        if (sel === '[role="alertdialog"]') return this.getAttribute('role') === 'alertdialog'
        if (sel === '[role="button"]') return this.getAttribute('role') === 'button'
        if (sel === '[role="heading"]') return this.getAttribute('role') === 'heading'
        if (sel === '[role="row"]') return this.getAttribute('role') === 'row'
        if (sel === '[role="listitem"]') return this.getAttribute('role') === 'listitem'
        if (sel === '[role="alert"]') return this.getAttribute('role') === 'alert'
        if (sel === '[role="status"]') return this.getAttribute('role') === 'status'
        if (sel === '[aria-modal="true"]') return this.getAttribute('aria-modal') === 'true'
        if (sel === '[data-unread="true"]') return this.getAttribute('data-unread') === 'true'
        if (sel === '[data-testid*="call" i]') return /call/i.test(this.getAttribute('data-testid') || '')
        if (sel === '[aria-label*="call" i]') return /call/i.test(this.getAttribute('aria-label') || '')
        if (sel === '[aria-label*="unread" i]') return /unread/i.test(this.getAttribute('aria-label') || '')
        if (sel === '[data-testid*="unread" i]') return /unread/i.test(this.getAttribute('data-testid') || '')
        if (sel === 'a[href*="/direct/t/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').includes('/direct/t/')
        return false
      })
  }
  closest(selector) {
    let cur = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentNode
    }
    return null
  }
  querySelectorAll(selector) {
    const out = []
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

class MockDocument {
  constructor() {
    this.listeners = new Map()
    this.documentElement = new MockElement('html', this)
    this.head = new MockElement('head', this)
    this.titleEl = new MockElement('title', this, {}, 'Instagram')
    this.head.appendChild(this.titleEl)
    this.body = new MockElement('body', this)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
  }
  get title() {
    return this.titleEl.textContent
  }
  set title(v) {
    this.titleEl.textContent = v
  }
  createElement(tag, attrs, text) {
    return new MockElement(tag, this, attrs, text)
  }
  querySelector(sel) {
    return this.documentElement.querySelector(sel)
  }
  querySelectorAll(sel) {
    return this.documentElement.querySelectorAll(sel)
  }
  addEventListener(type, cb) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(cb)
  }
  removeEventListener(type, cb) {
    const arr = this.listeners.get(type) || []
    this.listeners.set(type, arr.filter((x) => x !== cb))
  }
  dispatchClick(target) {
    for (const cb of this.listeners.get('click') || []) {
      cb({ target })
    }
  }
}

function createEnv(hostname = 'www.instagram.com', seedDom) {
  const doc = new MockDocument()
  if (seedDom) seedDom(doc)
  const observers = []
  let currentNow = 10_000
  const sent = []

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb
      this.target = null
      observers.push(this)
    }
    observe(target) {
      this.target = target
    }
    disconnect() {
      this.target = null
    }
    trigger(addedNodes = []) {
      this.cb([{ addedNodes }])
    }
  }

  const winListeners = new Map()
  const win = {
    location: { hostname },
    MutationObserver: MockMutationObserver,
    addEventListener(t, cb) {
      if (!winListeners.has(t)) winListeners.set(t, [])
      winListeners.get(t).push(cb)
    },
    removeEventListener(t, cb) {
      winListeners.set(t, (winListeners.get(t) || []).filter((x) => x !== cb))
    }
  }

  const cleanup = initInstagramNotificationsAndCallDetector({
    win,
    doc,
    ipc: { send: (channel, payload) => sent.push({ channel, payload }) },
    now: () => currentNow
  })

  return {
    doc,
    sent,
    advanceTime: (ms) => {
      currentNow += ms
    },
    triggerBody: (addedNodes = []) => {
      for (const obs of observers) {
        if (obs.target === doc.body) obs.trigger(addedNodes)
      }
    },
    triggerTitle: () => {
      for (const obs of observers) {
        if (obs.target === doc.titleEl) obs.trigger([])
      }
    },
    cleanup
  }
}

// 1. Incoming audio call detection + caller update + call end
{
  const env = createEnv('www.instagram.com')
  const dialog = env.doc.createElement('div', { role: 'dialog', 'aria-modal': 'true' })
  dialog.appendChild(env.doc.createElement('span', {}, 'Incoming audio call'))
  dialog.appendChild(env.doc.createElement('button', { 'aria-label': 'Answer audio call' }, 'Answer'))
  dialog.appendChild(env.doc.createElement('button', { 'aria-label': 'Decline call' }, 'Decline'))
  env.doc.body.appendChild(dialog)
  env.triggerBody([dialog])

  const starts = env.sent.filter((e) => e.channel === 'hub:incoming-call-start')
  assert.equal(starts.length, 1, 'Expected 1 incoming audio call start')
  assert.equal(starts[0].payload.callType, 'voice')
  assert.equal(starts[0].payload.callerName, undefined)

  // Caller name appears after initial render -> emits hub:incoming-call-update
  dialog.appendChild(env.doc.createElement('h2', {}, 'alex_dev'))
  env.triggerBody([])
  const updates = env.sent.filter((e) => e.channel === 'hub:incoming-call-update')
  assert.equal(updates.length, 1, 'Expected call update when caller name becomes available')
  assert.equal(updates[0].payload.callId, starts[0].payload.callId)
  assert.equal(updates[0].payload.callerName, 'alex_dev')

  // Call ends when dialog disappears -> emits hub:incoming-call-end
  env.doc.body.removeChild(dialog)
  env.triggerBody([])
  const ends = env.sent.filter((e) => e.channel === 'hub:incoming-call-end')
  assert.equal(ends.length, 1, 'Expected incoming call end when dialog removed')
  assert.equal(ends[0].payload.callId, starts[0].payload.callId)
  env.cleanup()
}

// 2. Incoming video call detection + click Decline clears call
{
  const env = createEnv('instagram.com')
  const dialog = env.doc.createElement('div', { role: 'dialog' })
  dialog.appendChild(env.doc.createElement('img', { alt: "priya_k's profile picture" }))
  dialog.appendChild(env.doc.createElement('span', {}, 'Incoming video call'))
  const acceptBtn = env.doc.createElement('button', { 'aria-label': 'Accept video call' }, 'Accept')
  const declineBtn = env.doc.createElement('button', { 'aria-label': 'Decline' }, 'Decline')
  dialog.appendChild(acceptBtn)
  dialog.appendChild(declineBtn)
  env.doc.body.appendChild(dialog)
  env.triggerBody([dialog])

  const starts = env.sent.filter((e) => e.channel === 'hub:incoming-call-start')
  assert.equal(starts.length, 1)
  assert.equal(starts[0].payload.callType, 'video')
  assert.equal(starts[0].payload.callerName, 'priya_k')

  env.doc.dispatchClick(declineBtn)
  const ends = env.sent.filter((e) => e.channel === 'hub:incoming-call-end')
  assert.equal(ends.length, 1, 'Clicking Decline should end active call immediately')
  env.cleanup()
}

// 2b. Outgoing call & ended/missed call dialogs must NOT trigger incoming call notifications
{
  const env = createEnv('www.instagram.com')
  const outgoingDialog = env.doc.createElement('div', { role: 'dialog', 'aria-modal': 'true' })
  outgoingDialog.appendChild(env.doc.createElement('span', {}, 'alex_dev'))
  outgoingDialog.appendChild(env.doc.createElement('span', {}, 'Calling...'))
  outgoingDialog.appendChild(env.doc.createElement('button', { 'aria-label': 'End call' }, 'End call'))
  env.doc.body.appendChild(outgoingDialog)
  env.triggerBody([outgoingDialog])

  const missedDialog = env.doc.createElement('div', { role: 'dialog' })
  missedDialog.appendChild(env.doc.createElement('span', {}, 'Missed call'))
  missedDialog.appendChild(env.doc.createElement('button', { 'aria-label': 'Dismiss' }, 'Dismiss'))
  env.doc.body.appendChild(missedDialog)
  env.triggerBody([missedDialog])

  assert.equal(env.sent.filter((e) => e.channel === 'hub:incoming-call-start').length, 0, 'Outgoing/missed dialogs must not trigger incoming call')
  env.cleanup()
}

// 3. DM notifications: existing unread ignored, outgoing ignored, duplicate suppressed, title fallback
{
  const env = createEnv('www.instagram.com', (doc) => {
    const oldRow = doc.createElement('div', { role: 'row', 'data-unread': 'true' })
    oldRow.appendChild(doc.createElement('span', {}, 'old_sender'))
    oldRow.appendChild(doc.createElement('span', {}, 'Old unread message'))
    doc.body.appendChild(oldRow)
  })

  const newRow = env.doc.createElement('div', { role: 'row', 'aria-label': 'Unread message from jordan_ui' })
  newRow.appendChild(env.doc.createElement('span', {}, 'jordan_ui'))
  newRow.appendChild(env.doc.createElement('span', {}, 'Hey, check the new build!'))
  env.doc.body.appendChild(newRow)
  env.triggerBody([newRow])

  // Duplicate mutation within dedupe window
  env.advanceTime(500)
  env.triggerBody([newRow])

  // Outgoing message row should be ignored
  const outRow = env.doc.createElement('div', { role: 'row', 'data-unread': 'true' })
  outRow.appendChild(env.doc.createElement('span', {}, 'self_user'))
  outRow.appendChild(env.doc.createElement('span', {}, 'You: Sounds good'))
  env.doc.body.appendChild(outRow)
  env.triggerBody([outRow])

  const dms = env.sent.filter((e) => e.channel === 'social:chat-notification')
  assert.equal(dms.length, 1, 'Expected exactly 1 DM notification (historical, duplicate, outgoing suppressed)')
  assert.equal(dms[0].payload.title, 'jordan_ui')
  assert.equal(dms[0].payload.body, 'Hey, check the new build!')
  assert.equal(dms[0].payload.showNative, true)

  // Title/nav unread count increase must NOT emit a generic "Instagram Direct: You have N unread messages" notification
  env.advanceTime(2500)
  env.doc.title = '(2) • Chats'
  env.triggerTitle()
  const dmsAfterTitle = env.sent.filter((e) => e.channel === 'social:chat-notification')
  assert.equal(dmsAfterTitle.length, 1, 'Unread count change must not generate generic unread-count notification')
  assert.equal(
    env.sent.filter((e) => e.channel === 'hub:account-unread-count').at(-1)?.payload.count,
    2,
    'Unread count should still update independently to 2'
  )

  // DM toast outside Direct Inbox (e.g. on Home route) emits sender + preview
  const toast = env.doc.createElement('div', { role: 'alert' }, 'Manu 💗 sent you a message: Hey!')
  env.doc.body.appendChild(toast)
  env.triggerBody([toast])
  const dmsAfterToast = env.sent.filter((e) => e.channel === 'social:chat-notification')
  assert.equal(dmsAfterToast.length, 2, 'In-page DM toast outside Direct Inbox should emit notification')
  assert.equal(dmsAfterToast[1].payload.title, 'Manu 💗')
  assert.equal(dmsAfterToast[1].payload.body, 'Hey!')

  // Chats list [role="button"] with existing read row updating preview -> emits DM notification
  const chatsList = env.doc.createElement('div', { 'aria-label': 'Chats' })
  const chatBtn = env.doc.createElement('div', { role: 'button' })
  chatBtn.appendChild(env.doc.createElement('img', { alt: "sam_k's profile picture", src: 'https://cdn.example.com/sam.jpg' }))
  chatBtn.appendChild(env.doc.createElement('span', {}, 'sam_k'))
  const previewSpan = env.doc.createElement('span', {}, 'Old read message')
  chatBtn.appendChild(previewSpan)
  chatsList.appendChild(chatBtn)
  env.doc.body.appendChild(chatsList)
  env.triggerBody([chatsList])

  previewSpan.textContent = 'Are you free now?'
  env.advanceTime(1000)
  env.triggerBody([])
  const dmsAfterPreviewChange = env.sent.filter((e) => e.channel === 'social:chat-notification')
  assert.equal(dmsAfterPreviewChange.length, 3, 'Existing chat row preview change should emit DM notification')
  assert.equal(dmsAfterPreviewChange[2].payload.title, 'sam_k')
  assert.equal(dmsAfterPreviewChange[2].payload.body, 'Are you free now?')
  assert.equal(dmsAfterPreviewChange[2].payload.icon, 'https://cdn.example.com/sam.jpg')
  env.cleanup()
}

// 2c. Live-browser evidence: tab title "<Caller> is calling" + subsequent dialog upgrade + call end
{
  const env = createEnv('www.instagram.com')
  env.doc.title = 'Manu 💗 is calling'
  env.triggerTitle()

  const starts = env.sent.filter((e) => e.channel === 'hub:incoming-call-start')
  assert.equal(starts.length, 1, 'Title "<Caller> is calling" should start incoming call')
  assert.equal(starts[0].payload.callerName, 'Manu 💗')
  assert.equal(starts[0].payload.callType, 'voice')

  // Dialog renders slightly later with video call info
  const dialog = env.doc.createElement('div', { 'data-testid': 'ig-call-overlay' })
  dialog.appendChild(env.doc.createElement('span', {}, 'Incoming video call'))
  dialog.appendChild(env.doc.createElement('button', { 'aria-label': 'Accept video call' }, 'Accept'))
  dialog.appendChild(env.doc.createElement('button', { 'aria-label': 'Decline' }, 'Decline'))
  env.doc.body.appendChild(dialog)
  env.triggerBody([dialog])

  const updates = env.sent.filter((e) => e.channel === 'hub:incoming-call-update')
  assert.equal(updates.length, 1, 'Call type should update to video when dialog mounts')
  assert.equal(updates[0].payload.callType, 'video')
  assert.equal(updates[0].payload.callerName, 'Manu 💗')

  // Call ends when both dialog & title clear
  env.doc.body.removeChild(dialog)
  env.doc.title = 'Instagram'
  env.triggerTitle()
  const ends = env.sent.filter((e) => e.channel === 'hub:incoming-call-end')
  assert.equal(ends.length, 1, 'Call should end when dialog and title clear')
  env.cleanup()
}

// 3b. Unread conversation counting, multiple unread conversations, read-state transitions & clearing
{
  const env = createEnv('www.instagram.com', (doc) => {
    const row1 = doc.createElement('div', { role: 'row', 'data-unread': 'true' })
    row1.appendChild(doc.createElement('span', {}, 'user_one'))
    row1.appendChild(doc.createElement('span', {}, 'First unread'))
    doc.body.appendChild(row1)
  })

  const initialUnread = env.sent.filter((e) => e.channel === 'hub:account-unread-count')
  assert.equal(initialUnread.at(-1)?.payload.count, 1, 'Initial unread row count should be 1')

  // Second unread conversation arrives -> count becomes 2
  const row2 = env.doc.createElement('div', { role: 'row', 'data-unread': 'true' })
  row2.appendChild(env.doc.createElement('span', {}, 'user_two'))
  row2.appendChild(env.doc.createElement('span', {}, 'Second unread'))
  env.doc.body.appendChild(row2)
  env.triggerBody([row2])
  assert.equal(
    env.sent.filter((e) => e.channel === 'hub:account-unread-count').at(-1)?.payload.count,
    2,
    'Multiple unread conversations should report count 2'
  )

  // User opens/reads row2 -> count decreases to 1
  row2.setAttribute('data-unread', 'false')
  env.triggerBody([])
  assert.equal(
    env.sent.filter((e) => e.channel === 'hub:account-unread-count').at(-1)?.payload.count,
    1,
    'Reading one conversation should decrease unread count to 1'
  )

  // User reads remaining conversation -> count clears to 0
  const row1 = env.doc.querySelector('[role="row"]')
  row1.setAttribute('data-unread', 'false')
  env.triggerBody([])
  assert.equal(
    env.sent.filter((e) => e.channel === 'hub:account-unread-count').at(-1)?.payload.count,
    0,
    'Reading all conversations should clear unread count to 0'
  )
  env.cleanup()
}

// 4. Instagram origin isolation: must NOT run on WhatsApp, Telegram, Teams, Zoom, or Google Meet
for (const nonIgHost of [
  'web.whatsapp.com',
  'web.telegram.org',
  'teams.microsoft.com',
  'zoom.us',
  'meet.google.com'
]) {
  const env = createEnv(nonIgHost)
  const dialog = env.doc.createElement('div', { role: 'dialog', 'aria-modal': 'true' })
  dialog.appendChild(env.doc.createElement('span', {}, 'alex_dev is calling...'))
  dialog.appendChild(env.doc.createElement('button', { 'aria-label': 'Answer' }, 'Answer'))
  dialog.appendChild(env.doc.createElement('button', { 'aria-label': 'Decline' }, 'Decline'))
  env.doc.body.appendChild(dialog)
  env.triggerBody([dialog])
  assert.equal(env.sent.length, 0, `Instagram detector must not run on ${nonIgHost}`)
  env.cleanup()
}

// 5. Main-process native notification, DND/permissions, logout/monitoring, and WhatsApp non-regression
{
  const ipcSrc = readFileSync(resolve('src/main/ipc.ts'), 'utf8')
  const notifSrc = readFileSync(resolve('src/main/notifications.ts'), 'utf8')
  const vmSrc = readFileSync(resolve('src/main/view-manager.ts'), 'utf8')
  const siteSrc = readFileSync(resolve('src/preload/site.ts'), 'utf8')

  assert.match(notifSrc, /notifyChat\(/, 'HubNotifications.notifyChat exists')
  assert.match(notifSrc, /if \(!this\.monitoringEnabled \|\| !Notification\.isSupported\(\)\) \{/, 'notifyChat gated on monitoringEnabled')
  assert.match(notifSrc, /this\.activate\(account\.id\)/, 'Clicking chat notification activates target account')
  assert.match(ipcSrc, /if \(!accounts\.getCurrentUser\(\)\) return/, 'social:chat-notification gated on logged-in user')
  assert.match(ipcSrc, /if \(candidate\.showNative === true\) \{[\s\S]*?if \(views\.areNotificationsEnabled\(accountId\)\)/, 'Native chat notification gated on DND/mute/permissions')
  assert.match(vmSrc, /ServiceWorkerRegistration\.prototype\.showNotification/, 'SW showNotification wrapped')
  assert.match(vmSrc, /setAccountUnread\(accountId: string, count: number\)/, 'Per-account unread setter exists in ViewManager')
  assert.match(ipcSrc, /hub:account-unread-count/, 'hub:account-unread-count IPC wired in main process')
  assert.match(vmSrc, /replace\(\/\^www\\\.\//, 'matchesOrigin normalizes www. for instagram.com')
  assert.match(siteSrc, /initWhatsAppCallDetector\(\)/, 'WhatsApp call detector preserved')
  assert.match(siteSrc, /initInstagramNotificationsAndCallDetector\(\)/, 'Instagram detector wired in site preload')
  assert.doesNotMatch(readFileSync(resolve('src/preload/instagram.ts'), 'utf8'), /setInterval\(/, 'Instagram detector must not use setInterval polling')
}

console.log('ALL INSTAGRAM NOTIFICATION & CALL TESTS PASSED')
