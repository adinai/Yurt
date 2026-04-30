/**
 * Cayu SDK - Main Entry Point
 *
 * Self-initializing SDK that provides Cayu platform integration.
 * This file is injected by cayu-pilot into the target application.
 *
 * Features:
 * - Element selection for AI-powered modifications (click to select)
 * - Navigation tracking (sends URL changes to parent)
 * - Error dialog (vanilla JS)
 * - Error telemetry (logs to server)
 * - Browser automation (Browser-Use agent)
 * - Login page detection and credential fill
 *
 * Event-based architecture:
 * - Listens for events from starter-base
 * - Sends messages to parent Cayu platform
 * - No imports required from starter-base
 */

import {
  sendToParent,
  sendErrorToParent,
  listenFromParent,
  listenFromParentMultiple,
  CayuMessageTypes,
  isInsideIframe,
} from './lib/cayu/parent-messaging'
import { initErrorTelemetry } from './lib/cayu/error-telemetry'
import { initErrorDialog } from './lib/cayu/error-dialog'
import { initOverlayInjector } from './lib/cayu/overlay-injector'
import { BrowserUseAgent } from './lib/cayu/browser-use-agent'

// =============================================================================
// TYPES
// =============================================================================

export interface ElementData {
  selector: string
  cayuSelector?: string  // data-cayu attribute value when available
  tag: string
  text: string
  route: string
  appType: 'web' | 'mobile'
}

// =============================================================================
// ELEMENT SELECTOR (Click to Select)
// =============================================================================

declare global {
  interface Window {
    cayuSDK: CayuSDK | undefined
  }
}

// Elements that are always inline/phrasing — never meaningful selection targets
const INLINE_TAGS = new Set([
  'SPAN', 'EM', 'STRONG', 'B', 'I', 'U', 'SMALL', 'MARK',
  'CODE', 'SUB', 'SUP', 'ABBR', 'CITE', 'KBD', 'SAMP', 'VAR',
  'TIME', 'DATA', 'LABEL', 'BR', 'WBR',
])

// Semantic containers — stop bubbling here, these are meaningful boundaries
const SEMANTIC_TAGS = new Set([
  'SECTION', 'ARTICLE', 'NAV', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE',
  'FORM', 'DIALOG', 'TABLE', 'UL', 'OL',
])

// Minimum dimensions to consider an element a meaningful selection target
const MIN_WIDTH = 48
const MIN_HEIGHT = 20

class CayuElementSelector {
  private isSelectionMode = false
  private hoveredElement: HTMLElement | null = null
  private originalStyles = new Map<string, string>()

  constructor() {
    this.setupMessageListener()
  }

  private setupMessageListener(): void {
    listenFromParentMultiple({
      [CayuMessageTypes.ENABLE_SELECTION_MODE]: () => this.enableSelectionMode(),
      [CayuMessageTypes.DISABLE_SELECTION_MODE]: () => this.disableSelectionMode(),
      [CayuMessageTypes.CLEAR_SELECTION]: () => this.clearSelection(),
    })
  }

  private enableSelectionMode(): void {
    if (this.isSelectionMode) return

    this.isSelectionMode = true
    document.body.style.cursor = 'crosshair'
    document.body.style.userSelect = 'none'

    document.addEventListener('mouseover', this.handleMouseOver, true)
    document.addEventListener('mouseout', this.handleMouseOut, true)
    document.addEventListener('click', this.handleClick, true)
    document.addEventListener('mousedown', this.preventDefault, true)
    document.addEventListener('contextmenu', this.preventDefault, true)
  }

  private disableSelectionMode(): void {
    if (!this.isSelectionMode) return

    this.isSelectionMode = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''

    document.removeEventListener('mouseover', this.handleMouseOver, true)
    document.removeEventListener('mouseout', this.handleMouseOut, true)
    document.removeEventListener('click', this.handleClick, true)
    document.removeEventListener('mousedown', this.preventDefault, true)
    document.removeEventListener('contextmenu', this.preventDefault, true)

    this.clearHighlight()
  }

  private preventDefault = (e: Event): void => {
    if (this.isSelectionMode) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  private resolveTarget(raw: HTMLElement): HTMLElement {
    // SVG internals → bubble to the <svg> root
    const svgRoot = raw.closest('svg')
    if (svgRoot && raw !== svgRoot) {
      return svgRoot as HTMLElement
    }

    let el = raw
    while (el.parentElement && el.parentElement.tagName !== 'BODY') {
      if (el.getAttribute('data-cayu')) break
      if (SEMANTIC_TAGS.has(el.tagName)) break

      const isInline = INLINE_TAGS.has(el.tagName)
      const rect = el.getBoundingClientRect()
      const tooSmall = rect.width < MIN_WIDTH || rect.height < MIN_HEIGHT

      if (!isInline && !tooSmall) break

      el = el.parentElement
    }

    return el
  }

  private handleMouseOver = (e: Event): void => {
    if (!this.isSelectionMode) return

    e.stopPropagation()
    e.preventDefault()

    const target = this.resolveTarget(e.target as HTMLElement)
    this.clearHighlight()

    this.hoveredElement = target
    this.originalStyles.set('outline', target.style.outline)
    this.originalStyles.set('outlineOffset', target.style.outlineOffset)
    this.originalStyles.set('cursor', target.style.cursor)

    target.style.outline = '2px solid #a855f7'
    target.style.outlineOffset = '2px'
    target.style.cursor = 'crosshair'
  }

  private handleMouseOut = (e: Event): void => {
    if (!this.isSelectionMode) return

    e.stopPropagation()
    e.preventDefault()

    const target = e.target as HTMLElement
    if (this.hoveredElement && (this.hoveredElement === target || this.hoveredElement.contains(target))) {
      const related = (e as MouseEvent).relatedTarget as HTMLElement | null
      if (!related || !this.hoveredElement.contains(related)) {
        this.restoreStyles(this.hoveredElement)
        this.hoveredElement = null
      }
    }
  }

  private handleClick = (e: Event): void => {
    if (!this.isSelectionMode) return

    e.preventDefault()
    e.stopPropagation()

    const target = this.resolveTarget(e.target as HTMLElement)

    try {
      const elementData = this.captureElementData(target)
      this.addPersistentHighlight(target)
      sendToParent(CayuMessageTypes.ELEMENT_SELECTED, elementData)
    } catch (error) {
      console.error('[Cayu SDK] Error capturing element data:', error)
    }

    this.disableSelectionMode()
  }

  private addPersistentHighlight(element: HTMLElement): void {
    document.querySelectorAll('.cayu-selected-element').forEach(el => {
      el.classList.remove('cayu-selected-element')
    })

    element.classList.add('cayu-selected-element')

    if (!document.getElementById('cayu-selection-styles')) {
      const style = document.createElement('style')
      style.id = 'cayu-selection-styles'
      style.textContent = `
        .cayu-selected-element {
          outline: 3px solid #a855f7 !important;
          outline-offset: 2px !important;
          position: relative !important;
        }
        .cayu-selected-element::before {
          content: '✓ Selected';
          position: absolute;
          top: -24px;
          left: 0;
          background: #a855f7;
          color: white;
          padding: 2px 8px;
          font-size: 11px;
          font-weight: 600;
          border-radius: 4px;
          z-index: 10000;
          font-family: system-ui, -apple-system, sans-serif;
        }
      `
      document.head.appendChild(style)
    }
  }

  private clearSelection(): void {
    document.querySelectorAll('.cayu-selected-element').forEach(el => {
      el.classList.remove('cayu-selected-element')
    })
  }

  private clearHighlight(): void {
    if (this.hoveredElement) {
      this.restoreStyles(this.hoveredElement)
      this.hoveredElement = null
    }
    this.originalStyles.clear()
  }

  private restoreStyles(element: HTMLElement): void {
    element.style.outline = this.originalStyles.get('outline') || ''
    element.style.outlineOffset = this.originalStyles.get('outlineOffset') || ''
    element.style.cursor = this.originalStyles.get('cursor') || ''
  }

  private captureElementData(element: HTMLElement): ElementData {
    const cayuSelector = this.findCayuSelector(element)
    return {
      selector: this.generateSelector(element),
      ...(cayuSelector && { cayuSelector }),
      tag: element.tagName.toLowerCase(),
      text: this.getElementText(element),
      route: window.location.pathname + window.location.search,
      appType: 'web'
    }
  }

  /**
   * Find the data-cayu attribute on the element or its closest ancestor
   */
  private findCayuSelector(element: HTMLElement): string | undefined {
    let current: HTMLElement | null = element
    while (current && current !== document.body) {
      const cayuAttr = current.getAttribute('data-cayu')
      if (cayuAttr) {
        return cayuAttr
      }
      current = current.parentElement
    }
    return undefined
  }

  private generateSelector(element: HTMLElement): string {
    if (element.id) {
      return `#${CSS.escape(element.id)}`
    }

    const path: string[] = []
    let currentElement: HTMLElement | null = element

    while (currentElement && currentElement.nodeType === Node.ELEMENT_NODE) {
      let selector = currentElement.tagName.toLowerCase()

      if (currentElement.id) {
        selector = `#${CSS.escape(currentElement.id)}`
        path.unshift(selector)
        break
      }

      const parent: HTMLElement | null = currentElement.parentElement
      if (parent) {
        const siblings = Array.from(parent.children).filter(
          (child: Element) => child.tagName === currentElement!.tagName
        )

        if (siblings.length > 1) {
          const index = siblings.indexOf(currentElement) + 1
          selector += `:nth-of-type(${index})`
        }
      }

      path.unshift(selector)

      if (currentElement.tagName.toLowerCase() === 'body' || path.length > 10) {
        break
      }

      currentElement = parent
    }

    return path.join(' > ')
  }

  private getElementText(element: HTMLElement): string {
    let text = ''

    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent
      }
    }

    if (!text.trim()) {
      text = element.textContent || ''
    }

    text = text.trim().replace(/\s+/g, ' ')
    return text.substring(0, 200)
  }
}

// =============================================================================
// LOGIN PAGE DETECTOR (Auto-detect login forms via DOM observation)
// =============================================================================

const EMAIL_SELECTORS = [
  'input[type="email"]',
  'input[name="email"]',
  'input[name="username"]',
  'input[id="email"]',
  'input[autocomplete="email"]',
  'input[autocomplete="username"]',
]

const PASSWORD_SELECTORS = [
  'input[type="password"]',
  'input[name="password"]',
  'input[id="password"]',
  'input[autocomplete="current-password"]',
]

class LoginPageDetector {
  private observer: MutationObserver
  private isOnLoginPage = false
  private debounceTimer: ReturnType<typeof setTimeout> | null = null

  constructor() {
    this.observer = new MutationObserver(() => this.scheduleCheck())

    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
    })

    // Initial check for login forms already in the DOM
    this.scheduleCheck()
  }

  private scheduleCheck(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => this.checkForLoginForm(), 300)
  }

  private checkForLoginForm(): void {
    // Check password first (less common) to short-circuit early
    const hasPassword = PASSWORD_SELECTORS.some(s => document.querySelector(s))
    if (!hasPassword && !this.isOnLoginPage) return
    const hasLoginForm = hasPassword && EMAIL_SELECTORS.some(s => document.querySelector(s))

    if (hasLoginForm && !this.isOnLoginPage) {
      this.isOnLoginPage = true
      window.dispatchEvent(new CustomEvent('cayu:on-login-page'))
    } else if (!hasLoginForm && this.isOnLoginPage) {
      this.isOnLoginPage = false
      window.dispatchEvent(new CustomEvent('cayu:left-login-page'))
    }
  }
}

// =============================================================================
// SDK MAIN CLASS
// =============================================================================

class CayuSDK {
  constructor() {
    // Initialize error dialog FIRST (shows user-friendly error UI)
    // Must be before initErrorTelemetry() so the listener is ready
    // when early errors are processed and dispatched
    initErrorDialog()

    // Initialize error telemetry (logs to server for debugging)
    // This also processes any early errors captured before initialization
    initErrorTelemetry()

    // Initialize overlay injector (adds "Send to Chat" to Vite/Django error overlays)
    initOverlayInjector()

    // Browser use agent works in both iframe and headless (Playwright) modes
    // Must be initialized before the iframe check to support worker browser testing
    new BrowserUseAgent()

    // Only initialize iframe-specific features if inside iframe
    if (!isInsideIframe()) {
      console.log('[Cayu SDK] Not in iframe, skipping parent messaging features')
      return
    }

    console.log('[Cayu SDK] Initializing in iframe mode')

    // Initialize element selector (click to select)
    new CayuElementSelector()

    // Initialize login page detector (auto-detects login forms via MutationObserver)
    new LoginPageDetector()

    // Setup automatic navigation tracking via history patching
    this.setupNavigationTracking()

    // Setup route discovery (broadcasts available routes to parent)
    this.setupRouteDiscovery()

    // Listen for navigate-to requests from parent (URL bar navigation)
    listenFromParent<{ path: string }>(
      CayuMessageTypes.NAVIGATE_TO,
      (data) => {
        if (!data.path?.startsWith('/')) return
        const router = (window as any).__cayuRouter
        if (router) {
          router.navigate({ to: data.path })
        } else {
          window.location.pathname = data.path
        }
      }
    )

    // Also listen for explicit navigation events from starter-base (backward compatibility)
    window.addEventListener('cayu:navigate', ((event: CustomEvent<{ url: string }>) => {
      sendToParent(CayuMessageTypes.NAVIGATION, event.detail)
    }) as EventListener)

    // Listen for "send to chat" requests (from error dialog or starter-base)
    window.addEventListener('cayu:send-error-to-chat', ((event: CustomEvent<{ message: string }>) => {
      sendErrorToParent(event.detail.message)
    }) as EventListener)

    // Listen for login page detection
    window.addEventListener('cayu:on-login-page', () => {
      sendToParent(CayuMessageTypes.ON_LOGIN_PAGE)
    })

    window.addEventListener('cayu:left-login-page', () => {
      sendToParent(CayuMessageTypes.LEFT_LOGIN_PAGE)
    })

    // Listen for credential fill requests from parent and auto-fill login forms
    listenFromParent<{ email: string; password: string }>(
      CayuMessageTypes.FILL_CREDENTIALS,
      (data) => {
        // Dispatch event for any custom handlers
        window.dispatchEvent(new CustomEvent('cayu:fill-credentials', { detail: data }))

        // Helper to set input value in a way that works with React forms
        const setInputValue = (input: HTMLInputElement, value: string) => {
          // Use native setter to bypass React's synthetic event system
          const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
          if (nativeSetter) {
            nativeSetter.call(input, value)
          } else {
            input.value = value
          }
          // Dispatch input event (React listens for this)
          input.dispatchEvent(new Event('input', { bubbles: true }))
          // Also dispatch change for good measure
          input.dispatchEvent(new Event('change', { bubbles: true }))
        }

        // Find and fill email input
        for (const selector of EMAIL_SELECTORS) {
          const emailInput = document.querySelector<HTMLInputElement>(selector)
          if (emailInput) {
            setInputValue(emailInput, data.email)
            console.log('[Cayu SDK] Filled email input:', selector)
            break
          }
        }

        // Find and fill password input
        for (const selector of PASSWORD_SELECTORS) {
          const passwordInput = document.querySelector<HTMLInputElement>(selector)
          if (passwordInput) {
            setInputValue(passwordInput, data.password)
            console.log('[Cayu SDK] Filled password input:', selector)
            break
          }
        }
      }
    )

    console.log('[Cayu SDK] Initialized successfully')

    // Signal to parent that SDK is ready to receive browser commands
    // This allows parent to skip arbitrary timeouts and send commands immediately
    sendToParent(CayuMessageTypes.SDK_READY, { timestamp: Date.now() })
  }

  private setupNavigationTracking(): void {
    const broadcastNavigation = () => {
      try {
        sendToParent(CayuMessageTypes.NAVIGATION, {
          url: window.location.pathname + window.location.search,
        })
      } catch (e) {
        console.error('[Cayu SDK] Navigation broadcast failed:', e)
      }
    }

    // Patch history methods to intercept programmatic navigation
    const originalPushState = history.pushState.bind(history)
    const originalReplaceState = history.replaceState.bind(history)

    history.pushState = (...args) => {
      originalPushState(...args)
      broadcastNavigation()
    }

    history.replaceState = (...args) => {
      originalReplaceState(...args)
      broadcastNavigation()
    }

    // Listen for popstate (browser back/forward)
    window.addEventListener('popstate', broadcastNavigation)

    // Broadcast initial URL
    broadcastNavigation()
  }

  private setupRouteDiscovery(): void {
    const broadcastRoutes = () => {
      const router = (window as any).__cayuRouter
      if (!router?.routeTree) return

      const routes: string[] = []
      const walk = (node: any) => {
        if (node.fullPath && !node.fullPath.startsWith('/_')) {
          routes.push(node.fullPath)
        }
        if (node.children) {
          for (const child of Object.values(node.children)) {
            walk(child)
          }
        }
      }
      walk(router.routeTree)
      sendToParent(CayuMessageTypes.ROUTES, { routes: [...new Set(routes)] })
    }

    // Broadcast routes on init (with delay to ensure router is ready)
    setTimeout(broadcastRoutes, 1000)

    // Re-broadcast when navigation happens (route tree may have changed via HMR)
    window.addEventListener('cayu:navigate', broadcastRoutes)
  }

  // Expose utility functions as methods
  sendToParent = sendToParent
  listenFromParent = listenFromParent
  listenFromParentMultiple = listenFromParentMultiple
  isInsideIframe = isInsideIframe
  MessageTypes = CayuMessageTypes
}

// =============================================================================
// AUTO-INITIALIZATION
// =============================================================================

// Initialize the SDK when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    window.cayuSDK = new CayuSDK()
  })
} else {
  window.cayuSDK = new CayuSDK()
}
