import { ipcRenderer } from 'electron'

export interface InstagramIpcBridge {
  send: (channel: string, payload?: unknown) => void
}

export interface InstagramDetectorOptions {
  doc?: Document
  win?: Window
  ipc?: InstagramIpcBridge
  now?: () => number
}

interface ActiveInstagramCall {
  callId: string
  callerName?: string
  callType: 'voice' | 'video'
  source: 'dialog' | 'title' | 'dialog+title'
}

const ACCEPT_BUTTON_REGEX = /\b(answer|accept|join(?:\s+call)?|pick\s+up)\b/i
const DECLINE_BUTTON_REGEX = /\b(decline|reject|ignore|dismiss)\b/i
const INCOMING_CALL_TEXT_REGEX = /\b(is\s+calling(?:\s+you)?|incoming\s+(?:audio|video|voice)?\s*call|audio\s+call|video\s+call)\b/i
const ENDED_CALL_TEXT_REGEX = /\b(call\s+ended|missed\s+call|no\s+answer|declined\s+the\s+call|you\s+declined)\b/i
const OUTGOING_CALL_TEXT_REGEX = /\b(calling\.\.\.|waiting\s+for)\b/i
const VIDEO_CALL_REGEX = /\b(video\s+call|incoming\s+video|answer\s+video|join\s+video|video)\b/i
const TITLE_CALL_REGEX = /^(.+?)\s+is\s+calling(?:\s*\.\.\.)?$/i
const GENERIC_CALLER_REGEX =
  /^(instagram|someone|incoming|audio|video|voice|call|calling|answer|accept|join|join\s+call|pick\s+up|decline|reject|ignore|dismiss|end\s+call|close|mute|camera|microphone|profile\s+picture|avatar|user\s+avatar)$/i
const OUTGOING_DM_REGEX = /^(you:|you\s+sent\b|seen\b|active\s+(?:now|\d+[mhd]\s+ago)|typing\.\.\.)/i

function isInstagramHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === 'instagram.com' || host.endsWith('.instagram.com')
}

function isElementVisible(el: Element): boolean {
  if (el.nodeType !== 1) return true
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false
  const style = (el as HTMLElement).style
  if (style?.display === 'none' || style?.visibility === 'hidden') return false
  return true
}

function cleanProfileAlt(alt: string): string {
  return alt
    .replace(/'s\s+profile\s+picture$/i, '')
    .replace(/'s\s+avatar$/i, '')
    .trim()
}

function isValidCallerCandidate(text: string): boolean {
  const cleaned = text.trim()
  if (!cleaned || cleaned.length > 80) return false
  if (GENERIC_CALLER_REGEX.test(cleaned)) return false
  if (INCOMING_CALL_TEXT_REGEX.test(cleaned)) return false
  if (ACCEPT_BUTTON_REGEX.test(cleaned) || DECLINE_BUTTON_REGEX.test(cleaned)) return false
  return true
}

function extractCallerFromTitle(title: string): string | undefined {
  const trimmed = title.replace(/\s+/g, ' ').trim()
  const match = trimmed.match(TITLE_CALL_REGEX)
  if (!match || !match[1]) return undefined
  const candidate = match[1].trim()
  if (!isValidCallerCandidate(candidate)) return undefined
  return candidate
}

function getButtonAccessibleText(btn: Element): string {
  const parts = [
    btn.getAttribute('aria-label') || '',
    btn.getAttribute('title') || '',
    btn.textContent || ''
  ]
  const nestedLabeled = btn.querySelectorAll('[aria-label], title')
  for (const child of nestedLabeled) {
    parts.push(child.getAttribute('aria-label') || child.textContent || '')
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function extractCallerName(container: Element): string | undefined {
  const fullText = (container.textContent || '').replace(/\s+/g, ' ').trim()
  const callingMatch = fullText.match(/([^\n\r]{1,60}?)\s+is\s+calling(?:\s+you)?/i)
  if (callingMatch && callingMatch[1]) {
    const candidate = callingMatch[1].trim()
    if (isValidCallerCandidate(candidate)) {
      return candidate
    }
  }

  const prioritySelectors = ['[role="heading"]', 'h1', 'h2', 'h3', 'h4', 'strong', 'span', 'div']
  for (const selector of prioritySelectors) {
    const nodes = container.querySelectorAll(selector)
    for (const node of nodes) {
      if (node.closest('button, [role="button"]')) continue
      if (node.children.length > 2) continue
      const text = (node.textContent || '').replace(/\s+/g, ' ').trim()
      if (isValidCallerCandidate(text)) {
        return text
      }
    }
  }

  const images = container.querySelectorAll('img[alt]')
  for (const img of images) {
    const alt = cleanProfileAlt(img.getAttribute('alt') || '')
    if (isValidCallerCandidate(alt)) {
      return alt
    }
  }

  return undefined
}

function detectIncomingCallInContainer(container: Element): { callType: 'voice' | 'video'; callerName?: string } | null {
  if (!isElementVisible(container)) return null

  const buttons = Array.from(container.querySelectorAll('button, [role="button"]')).filter(isElementVisible)
  let hasAccept = false
  let hasDecline = false
  let videoSignal = false

  for (const btn of buttons) {
    const label = getButtonAccessibleText(btn)
    if (ACCEPT_BUTTON_REGEX.test(label)) {
      hasAccept = true
      if (VIDEO_CALL_REGEX.test(label)) videoSignal = true
    }
    if (DECLINE_BUTTON_REGEX.test(label)) {
      hasDecline = true
    }
  }

  const containerText = `${container.getAttribute('aria-label') || ''} ${container.textContent || ''}`.replace(/\s+/g, ' ').trim()
  const hasIncomingText = INCOMING_CALL_TEXT_REGEX.test(containerText)
  const hasEndedText = ENDED_CALL_TEXT_REGEX.test(containerText)
  const hasOutgoingOnlyText = OUTGOING_CALL_TEXT_REGEX.test(containerText) && !hasAccept

  if (hasOutgoingOnlyText) {
    return null
  }

  if (hasEndedText && !(hasAccept && hasDecline)) {
    return null
  }

  if (!((hasAccept && hasDecline) || (hasAccept && hasIncomingText))) {
    return null
  }

  if (!videoSignal && VIDEO_CALL_REGEX.test(containerText)) {
    videoSignal = true
  }

  return {
    callType: videoSignal ? 'video' : 'voice',
    callerName: extractCallerName(container)
  }
}

function hasOutgoingOnlyCallDialog(doc: Document): boolean {
  const dialogs = doc.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
  for (const dialog of dialogs) {
    if (!isElementVisible(dialog)) continue
    const text = (dialog.textContent || '').replace(/\s+/g, ' ').trim()
    if (!OUTGOING_CALL_TEXT_REGEX.test(text)) continue
    const buttons = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter(isElementVisible)
    const hasAccept = buttons.some((b) => ACCEPT_BUTTON_REGEX.test(getButtonAccessibleText(b)))
    if (!hasAccept) return true
  }
  return false
}

function findIncomingCallState(doc: Document): {
  container: Element | null
  callType: 'voice' | 'video'
  callerName?: string
  source: 'dialog' | 'title' | 'dialog+title'
} | null {
  const titleCaller = extractCallerFromTitle(doc.title || '')

  const candidates = doc.querySelectorAll(
    '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [data-testid*="call" i], [aria-label*="call" i]'
  )
  for (const container of candidates) {
    const detected = detectIncomingCallInContainer(container)
    if (detected) {
      return {
        container,
        callType: detected.callType,
        callerName: detected.callerName || titleCaller,
        source: titleCaller ? 'dialog+title' : 'dialog'
      }
    }
  }

  // Fallback for call overlays that omit role="dialog"
  const buttons = doc.querySelectorAll('button, [role="button"]')
  for (const btn of buttons) {
    if (!isElementVisible(btn)) continue
    if (!ACCEPT_BUTTON_REGEX.test(getButtonAccessibleText(btn))) continue
    let ancestor: Element | null = btn.parentNode as Element | null
    for (let depth = 0; depth < 6 && ancestor && ancestor.nodeType === 1; depth += 1) {
      if (ancestor.tagName === 'BODY' || ancestor.tagName === 'HTML') break
      const detected = detectIncomingCallInContainer(ancestor)
      if (detected) {
        return {
          container: ancestor,
          callType: detected.callType,
          callerName: detected.callerName || titleCaller,
          source: titleCaller ? 'dialog+title' : 'dialog'
        }
      }
      ancestor = ancestor.parentNode as Element | null
    }
  }

  // Live Chrome evidence: Instagram sets tab title to "<Caller> is calling"
  if (titleCaller && !hasOutgoingOnlyCallDialog(doc)) {
    const bodyText = (doc.body?.textContent || '').replace(/\s+/g, ' ')
    const isVideo = VIDEO_CALL_REGEX.test(doc.title || '') || /\bincoming\s+video\s+call\b/i.test(bodyText)
    return {
      container: null,
      callType: isVideo ? 'video' : 'voice',
      callerName: titleCaller,
      source: 'title'
    }
  }

  return null
}

function parseTitleUnreadCount(title: string): number {
  const match = title.match(/^\((\d+)\)/)
  return match ? Number.parseInt(match[1], 10) : 0
}

function parseDirectNavBadgeCount(doc: Document): number {
  const navCandidates = doc.querySelectorAll(
    'a[href*="/direct/"], [aria-label*="Direct" i], [aria-label*="Messages" i], [aria-label*="Messenger" i]'
  )
  let best = 0
  for (const el of navCandidates) {
    if (!isElementVisible(el)) continue
    const aria = el.getAttribute('aria-label') || ''
    const ariaMatch = aria.match(/\b(\d+)\s+(?:new|unread)\b/i)
    if (ariaMatch) {
      best = Math.max(best, Number.parseInt(ariaMatch[1], 10))
    }
    const badges = el.querySelectorAll('span, div')
    for (const node of badges) {
      if (node.children.length > 0) continue
      const txt = (node.textContent || '').trim()
      if (/^\d{1,3}$/.test(txt)) {
        best = Math.max(best, Number.parseInt(txt, 10))
      } else if (/^99\+$/.test(txt)) {
        best = Math.max(best, 99)
      }
    }
  }
  return best
}

const NON_THREAD_BUTTON_REGEX =
  /^(send|new message|audio call|video call|back|close|profile|home|search|explore|reels|notifications|create|more|settings|like|reply|forward|delete|info)$/i

function isThreadRowUnread(row: Element, win: Window): boolean {
  if (!isElementVisible(row)) return false
  const rowAria = row.getAttribute('aria-label') || ''
  if (/\bunread\b/i.test(rowAria)) return true
  if (row.getAttribute('data-unread') === 'true') return true
  const unreadMarker = row.querySelector('[aria-label*="unread" i], [data-testid*="unread" i], [data-unread="true"]')
  if (unreadMarker) return true

  const leafNodes = row.querySelectorAll('span, div')
  for (const node of leafNodes) {
    if (node.children.length > 0) continue
    const txt = (node.textContent || '').trim()
    if (/^unread$/i.test(txt)) return true
  }

  if (typeof win.getComputedStyle === 'function') {
    try {
      for (const node of leafNodes) {
        const style = win.getComputedStyle(node)
        const bg = style.backgroundColor || ''
        if (bg === 'rgb(0, 149, 246)' || bg === 'rgb(55, 151, 240)') {
          return true
        }
        const txt = (node.textContent || '').trim()
        if (txt.length > 0 && !/^\d+[smhdw]$|^•$|^·$/i.test(txt)) {
          const fw = style.fontWeight
          if (fw === 'bold' || Number(fw) >= 600) {
            return true
          }
        }
      }
    } catch {
      // Ignore computed style errors in non-browser test environments
    }
  }

  return false
}

function extractThreadRowInfo(
  row: Element,
  win: Window
): { sender: string; preview: string; icon?: string; signature: string; unread: boolean } | null {
  if (!isElementVisible(row)) return null

  const unread = isThreadRowUnread(row, win)
  const textParts: string[] = []
  const walkerNodes = row.querySelectorAll('span, div, p, strong')
  for (const node of walkerNodes) {
    if (node.children.length > 0) continue
    const txt = (node.textContent || '').replace(/\s+/g, ' ').trim()
    if (!txt || txt === '•' || txt === '·') continue
    if (/^\d+[smhdw]$|^now$|^just now$|^unread$/i.test(txt)) continue
    if (!textParts.includes(txt)) {
      textParts.push(txt)
    }
  }

  const img = row.querySelector('img[alt], img[src]')
  let sender = textParts[0] || ''
  if (!sender) {
    sender = cleanProfileAlt(img?.getAttribute('alt') || '')
  }
  if (!sender || NON_THREAD_BUTTON_REGEX.test(sender)) return null

  // Require at least a profile image, unread state, or a preview line so generic nav buttons are skipped
  if (!img && !unread && textParts.length < 2) return null

  const preview = textParts[1] || 'New direct message'
  if (OUTGOING_DM_REGEX.test(preview)) {
    return null
  }

  const rawSrc = img?.getAttribute('src') || ''
  const icon = /^https:\/\//i.test(rawSrc) ? rawSrc : undefined

  return {
    sender: sender.slice(0, 100),
    preview: preview.slice(0, 300),
    icon,
    signature: `${sender.toLowerCase()}::${preview.toLowerCase()}`,
    unread
  }
}

export function initInstagramNotificationsAndCallDetector(options: InstagramDetectorOptions = {}): () => void {
  const win = options.win ?? window
  const doc = options.doc ?? document
  const ipc = options.ipc ?? ipcRenderer
  const now = options.now ?? (() => Date.now())

  if (!isInstagramHost(win.location.hostname)) {
    return () => {}
  }

  let activeCall: ActiveInstagramCall | null = null
  let activeCallContainer: Element | null = null

  const recentDmNotifications = new Map<string, number>()
  const knownThreadSignatures = new WeakMap<Element, string>()
  const knownThreadPreviews = new WeakMap<Element, string>()
  let hasSeededThreads = false
  let lastDomDmTimestamp = 0
  let lastTitleText = doc.title || ''
  let lastTitleUnreadCount = parseTitleUnreadCount(lastTitleText)
  let lastReportedUnread = -1
  let lastNotifiedUnreadBadgeCount = Math.max(parseDirectNavBadgeCount(doc), lastTitleUnreadCount)

  const emitDmNotification = (source: string, title: string, body: string, tag?: string, icon?: string): void => {
    const cleanTitle = title.trim().slice(0, 100)
    const cleanBody = body.trim().slice(0, 300)
    if (!cleanTitle) return

    const ts = now()
    for (const [key, prevTs] of recentDmNotifications.entries()) {
      if (ts - prevTs > 5000) {
        recentDmNotifications.delete(key)
      }
    }

    const dedupeKey = `${cleanTitle.toLowerCase()}::${cleanBody.toLowerCase()}`
    const prev = recentDmNotifications.get(dedupeKey)
    if (prev !== undefined && ts - prev < 4000) {
      console.log(`[INSTAGRAM-DM] Duplicate DM suppressed (source: ${source})`)
      return
    }

    recentDmNotifications.set(dedupeKey, ts)
    lastDomDmTimestamp = ts
    console.log(`[INSTAGRAM-DM] Emitting social:chat-notification (source: ${source}, hasSender: true)`)
    ipc.send('social:chat-notification', {
      title: cleanTitle,
      body: cleanBody,
      tag: tag || `ig-dm-${ts}`,
      icon,
      showNative: true
    })
  }

  const endActiveCall = (reason: string): void => {
    if (!activeCall) return
    const ended = activeCall
    activeCall = null
    activeCallContainer = null
    console.log(`[INSTAGRAM-CALL] Call-end detected (callId: ${ended.callId}, reason: ${reason}); emitting hub:incoming-call-end`)
    ipc.send('hub:incoming-call-end', { callId: ended.callId })
  }

  const evaluateCallState = (): void => {
    const detected = findIncomingCallState(doc)
    if (detected) {
      activeCallContainer = detected.container
      if (!activeCall) {
        const callId = `ig-call-${now()}-${Math.random().toString(36).slice(2, 7)}`
        activeCall = {
          callId,
          callerName: detected.callerName,
          callType: detected.callType,
          source: detected.source
        }
        console.log(
          `[INSTAGRAM-CALL] Incoming call discovered (${detected.source}) -> emitting hub:incoming-call-start (callId: ${callId}, callType: ${detected.callType}, hasCaller: ${Boolean(detected.callerName)})`
        )
        ipc.send('hub:incoming-call-start', {
          callId,
          callerName: detected.callerName,
          callType: detected.callType
        })
      } else if (
        (detected.callerName && detected.callerName !== activeCall.callerName) ||
        detected.callType !== activeCall.callType
      ) {
        activeCall.callerName = detected.callerName ?? activeCall.callerName
        activeCall.callType = detected.callType
        activeCall.source = detected.source
        console.log(
          `[INSTAGRAM-CALL] Caller/type updated (${detected.source}) -> emitting hub:incoming-call-update (callId: ${activeCall.callId}, callType: ${activeCall.callType}, hasCaller: ${Boolean(activeCall.callerName)})`
        )
        ipc.send('hub:incoming-call-update', {
          callId: activeCall.callId,
          callerName: activeCall.callerName,
          callType: activeCall.callType
        })
      }
    } else if (activeCall) {
      endActiveCall('call-ui-and-title-cleared')
    }
  }

  const evaluateUnreadAndThreads = (initialSeed: boolean): void => {
    const rows = doc.querySelectorAll(
      '[role="row"], [role="listitem"], a[href*="/direct/t/"], [role="list"] [role="button"], [role="grid"] [role="button"], [aria-label*="Chats" i] [role="button"], [aria-label*="Thread" i] [role="button"], [aria-label*="Messages" i] [role="button"]'
    )
    let unreadRowCount = 0
    const isInitialHydrationPass = initialSeed || (!hasSeededThreads && rows.length > 0)
    if (rows.length > 0) {
      hasSeededThreads = true
    }

    for (const row of rows) {
      const info = extractThreadRowInfo(row, win)
      if (!info) {
        knownThreadSignatures.delete(row)
        continue
      }

      const prevPreview = knownThreadPreviews.get(row)
      knownThreadPreviews.set(row, info.signature)

      if (info.unread) {
        unreadRowCount += 1
        const prevSig = knownThreadSignatures.get(row)
        if (prevSig !== info.signature) {
          knownThreadSignatures.set(row, info.signature)
          if (!isInitialHydrationPass) {
            emitDmNotification(
              'thread-unread',
              info.sender,
              info.preview,
              `ig-thread-${info.sender.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
              info.icon
            )
          }
        }
      } else {
        knownThreadSignatures.delete(row)
        if (!isInitialHydrationPass && prevPreview !== undefined && prevPreview !== info.signature) {
          emitDmNotification(
            'thread-preview-change',
            info.sender,
            info.preview,
            `ig-thread-${info.sender.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
            info.icon
          )
        }
      }
    }

    const navBadgeCount = parseDirectNavBadgeCount(doc)
    const titleCount = parseTitleUnreadCount(doc.title || '')
    const totalUnread = Math.max(unreadRowCount, navBadgeCount, titleCount)

    if (totalUnread !== lastReportedUnread) {
      const phase = initialSeed ? 'initial' : 'transition'
      console.log(
        `[INSTAGRAM-UNREAD] Unread count (${phase}): ${lastReportedUnread === -1 ? 0 : lastReportedUnread} -> ${totalUnread} (rows: ${unreadRowCount}, nav: ${navBadgeCount}, title: ${titleCount})`
      )
      lastReportedUnread = totalUnread
      ipc.send('hub:account-unread-count', { count: totalUnread })
    }

    if (!initialSeed) {
      const nonRowBadge = Math.max(navBadgeCount, titleCount)
      if (nonRowBadge > lastNotifiedUnreadBadgeCount && now() - lastDomDmTimestamp > 1500) {
        console.log(
          `[INSTAGRAM-DM] Unread badge/title increased (${lastNotifiedUnreadBadgeCount} -> ${nonRowBadge}) without accessible sender/message in DOM; skipping generic notification`
        )
      }
      lastNotifiedUnreadBadgeCount = nonRowBadge
    } else {
      lastNotifiedUnreadBadgeCount = Math.max(navBadgeCount, titleCount)
    }
  }

  const checkToastAlerts = (addedNodes: NodeList): void => {
    for (const node of addedNodes) {
      if (node.nodeType !== 1) continue
      const el = node as Element
      const alerts = el.matches('[role="alert"], [role="status"]')
        ? [el]
        : Array.from(el.querySelectorAll('[role="alert"], [role="status"]'))
      const candidates = alerts.length > 0 ? alerts : [el]
      for (const alert of candidates) {
        if (!isElementVisible(alert)) continue
        const text = (alert.textContent || '').replace(/\s+/g, ' ').trim()
        if (!text || text.length > 220) continue
        const sentMatch = text.match(
          /^([^\n\r]{1,50}?)\s+(?:sent\s+(?:you\s+)?a\s+(message|photo|video|voice\s+message|reel|clip|post)|replied\s+to\s+you)(?::\s*(.+))?$/i
        )
        if (sentMatch) {
          const sender = sentMatch[1].trim()
          const kind = sentMatch[2]?.toLowerCase()
          const body = (sentMatch[3] || (kind ? `Sent a ${kind}` : 'Replied to you')).trim()
          const img = alert.querySelector('img[src]')
          const rawSrc = img?.getAttribute('src') || ''
          const icon = /^https:\/\//i.test(rawSrc) ? rawSrc : undefined
          emitDmNotification('toast-alert', sender, body, undefined, icon)
        }
      }
    }
  }

  const MutationObserverCtor =
    (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ?? MutationObserver
  const bodyObserver = new MutationObserverCtor((mutations: MutationRecord[]) => {
    evaluateCallState()
    for (const mutation of mutations) {
      if (mutation.addedNodes && mutation.addedNodes.length > 0) {
        checkToastAlerts(mutation.addedNodes)
      }
    }
    evaluateUnreadAndThreads(false)
  })

  let titleObserver: MutationObserver | null = null
  let headObserver: MutationObserver | null = null
  let observedTitleEl: Element | null = null
  let observedHeadEl: Element | null = null
  let bodyObserved = false

  const attachTitleObserver = (): void => {
    const headEl = doc.head ?? doc.querySelector('head')
    if (headEl && headEl !== observedHeadEl) {
      headObserver?.disconnect()
      observedHeadEl = headEl
      headObserver = new MutationObserverCtor(() => {
        attachTitleObserver()
        evaluateCallState()
      })
      headObserver.observe(headEl, { childList: true })
    }

    const titleEl = doc.querySelector('title')
    if (!titleEl || titleEl === observedTitleEl) return
    titleObserver?.disconnect()
    observedTitleEl = titleEl
    const observer = new MutationObserverCtor(() => {
      const nextTitle = doc.title || ''
      if (nextTitle !== lastTitleText) {
        lastTitleText = nextTitle
        console.log(
          `[INSTAGRAM-TITLE] Document title changed (hasCallerPattern: ${Boolean(extractCallerFromTitle(nextTitle))}, unreadCount: ${parseTitleUnreadCount(nextTitle)})`
        )
      }
      evaluateCallState()
      lastTitleUnreadCount = parseTitleUnreadCount(nextTitle)
      evaluateUnreadAndThreads(false)
    })
    observer.observe(titleEl, { childList: true, characterData: true, subtree: true })
    titleObserver = observer
    console.log('[INSTAGRAM-TITLE] Title MutationObserver attached')
  }

  const startObserving = (): void => {
    const rootTarget = doc.body ?? doc.documentElement
    if (rootTarget && !bodyObserved) {
      bodyObserved = true
      bodyObserver.observe(rootTarget, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-label', 'aria-hidden', 'hidden', 'data-unread', 'style']
      })
      console.log(`[INSTAGRAM-CALL] DOM MutationObserver attached on <${rootTarget.tagName.toLowerCase()}>`)
    }

    attachTitleObserver()

    if (doc.body) {
      evaluateUnreadAndThreads(true)
      evaluateCallState()
    }
  }

  console.log(`[INSTAGRAM-CALL] Preload detector initialized for host ${win.location.hostname} (readyState: ${doc.readyState})`)
  if (doc.body && doc.querySelector('title')) {
    startObserving()
  } else {
    doc.addEventListener('DOMContentLoaded', startObserving, { once: true })
  }

  const onClick = (event: Event): void => {
    if (!activeCall || !activeCallContainer) return
    const target = event.target as Node | null
    if (!target || target.nodeType !== 1) return
    const btn = (target as Element).closest('button, [role="button"]')
    if (!btn || !activeCallContainer.contains(btn)) return
    const label = getButtonAccessibleText(btn)
    if (ACCEPT_BUTTON_REGEX.test(label) || DECLINE_BUTTON_REGEX.test(label)) {
      endActiveCall('button-clicked')
    }
  }

  const onVisibilityOrFocus = (): void => {
    evaluateUnreadAndThreads(false)
    evaluateCallState()
  }

  const onBeforeUnload = (): void => {
    endActiveCall('beforeunload')
  }

  doc.addEventListener('click', onClick, true)
  win.addEventListener('focus', onVisibilityOrFocus)
  doc.addEventListener('visibilitychange', onVisibilityOrFocus)
  win.addEventListener('beforeunload', onBeforeUnload)

  return () => {
    bodyObserver.disconnect()
    headObserver?.disconnect()
    titleObserver?.disconnect()
    doc.removeEventListener('click', onClick, true)
    win.removeEventListener('focus', onVisibilityOrFocus)
    doc.removeEventListener('visibilitychange', onVisibilityOrFocus)
    win.removeEventListener('beforeunload', onBeforeUnload)
    endActiveCall('cleanup')
  }
}
