/**
 * Browser Use Agent
 *
 * Executes browser commands received from the Cayu platform (via postMessage).
 * Handles clicks, typing, form interactions, navigation, and element queries.
 *
 * Only active when running inside an iframe (Cayu platform).
 */

import {
  isInsideIframe,
  sendToParent,
  listenFromParentMultiple,
  CayuMessageTypes,
} from './parent-messaging'
import { ViteError, parseViteError, parseDjangoPageError } from './vite-error-detector'

// =============================================================================
// TYPES
// =============================================================================

export interface BrowserCommand {
  action: 'click' | 'type' | 'select' | 'waitFor' | 'navigate' | 'getElements' | 'screenshot' | 'getValue' | 'isVisible' | 'hover' | 'clear' | 'scrollTo' | 'getPageInfo' | 'reload' | 'setViewport' | 'uploadFile'
  selector?: string
  text?: string
  path?: string
  value?: string
  timeout?: number
  continueOnError?: boolean
  viewport?: 'desktop' | 'mobile'
  /** File name for uploadFile action */
  fileName?: string
  /** MIME type for uploadFile action (default: inferred from fileName) */
  mimeType?: string
}

export interface CommandResult {
  step: number
  action: string
  success: boolean
  error?: string
  element?: string
  value?: string
  elements?: string[]
  visible?: boolean
  /** UI state after action */
  uiState?: UIState
  /** Form validation errors (from aria-invalid inputs) */
  validationErrors?: { field: string; message: string }[]
  /** Selectors available in newly opened overlays (dropdowns, dialogs, menus) */
  newOverlaySelectors?: string[]
}

export interface UIState {
  /** Current URL */
  url: string
  /** Page title */
  title?: string
  /** All state-related attributes on the interacted element */
  elementAttrs?: Record<string, string>
  /** Descriptions of currently open overlays (popovers, modals, menus) */
  openOverlays: string[]
}

interface NetworkError {
  url: string
  status: number
  body: string
  method: string
}

interface StoredError {
  message: string
  stack?: string
  timestamp: number
  type: string
  severity: string
}

// Type for html2canvas function loaded from CDN
type Html2CanvasFn = (element: HTMLElement, options?: object) => Promise<HTMLCanvasElement>

interface WindowWithHtml2Canvas extends Window {
  html2canvas?: Html2CanvasFn
}

// =============================================================================
// CONSTANTS
// =============================================================================

const HTML2CANVAS_CDN_URL = 'https://cdn.jsdelivr.net/npm/html2canvas-pro@1.5.8/dist/html2canvas-pro.min.js'
const HTML2CANVAS_LOAD_TIMEOUT_MS = 10000 // 10 seconds

// =============================================================================
// BROWSER USE AGENT
// =============================================================================

export class BrowserUseAgent {
  private networkErrors: NetworkError[] = []
  private viteErrors: ViteError[] = []
  private isExecuting = false
  private currentSessionId: string | null = null
  private cancelled = false
  private cleanupFn: (() => void) | null = null
  private headless = false

  /** Persistent error store - survives dialog dismissal, cleared on HMR success */
  private errorStore: StoredError[] = []

  /** Track highlighted elements for cleanup - prevents orphaned highlights after session ends */
  private highlightCleanups: Map<HTMLElement, () => void> = new Map()

  constructor() {
    const isHeadless = (window as any).__CAYU_HEADLESS === true

    if (!isHeadless && !isInsideIframe()) {
      return
    }

    this.headless = isHeadless

    if (!isHeadless) {
      this.setupMessageListener()
    }
    this.setupErrorListener()
    this.setupHMRListener()
    this.captureExistingErrors()
    this.interceptNetworkErrors()
    this.interceptViteErrors()

    if (isHeadless) {
      // Expose instance for Playwright to call via page.evaluate()
      ;(window as any).__cayuBrowserAgent = this
    }

    console.log(`[BrowserUseAgent] Initialized (${isHeadless ? 'headless' : 'iframe'})`)
  }

  /**
   * Public API for headless mode (Playwright).
   * Executes commands and returns results directly instead of via postMessage.
   */
  async runCommands(commands: BrowserCommand[], includeScreenshot?: boolean): Promise<{
    results: CommandResult[]
    errors: { frontend?: StoredError[]; network: NetworkError[]; vite: ViteError[] }
    screenshot?: string
  }> {
    if (this.isExecuting) {
      return { results: [{ step: 0, action: 'error', success: false, error: 'Already executing' }], errors: { network: [], vite: [] } }
    }

    this.isExecuting = true
    this.currentSessionId = `headless-${Date.now()}`
    this.cancelled = false
    this.networkErrors = []
    this.viteErrors = []
    this.errorStore = []

    const results: CommandResult[] = []

    for (let i = 0; i < commands.length; i++) {
      if (this.cancelled) {
        results.push({ step: i, action: commands[i].action, success: false, error: 'Cancelled' })
        break
      }
      const result = await this.executeCommand(commands[i], i)
      results.push(result)
      if (!result.success && !commands[i].continueOnError) break
    }

    this.clearAllHighlights()

    let screenshot: string | undefined
    if (includeScreenshot) {
      const hasErrorDialog = document.getElementById('cayu-error-dialog') ||
                             document.getElementById('cayu-django-error-dialog') ||
                             document.querySelector('vite-error-overlay')
      if (!hasErrorDialog) {
        try { screenshot = await this.captureScreenshot() } catch { /* skip */ }
      }
    }

    this.isExecuting = false

    return {
      results,
      errors: {
        frontend: this.errorStore.length > 0 ? this.errorStore : undefined,
        network: this.networkErrors,
        vite: this.viteErrors,
      },
      screenshot,
    }
  }

  private setupMessageListener(): void {
    this.cleanupFn = listenFromParentMultiple({
      [CayuMessageTypes.BROWSER_COMMAND]: (data: unknown) => {
        const { sessionId, commands, includeScreenshot } = data as { sessionId: string; commands: BrowserCommand[]; includeScreenshot?: boolean }
        this.executeCommands(sessionId, commands, includeScreenshot)
      },
      [CayuMessageTypes.BROWSER_CANCEL]: (data: unknown) => {
        const { sessionId } = data as { sessionId: string }
        if (this.currentSessionId === sessionId) {
          console.log('[BrowserUseAgent] Cancelling session:', sessionId)
          this.cancelled = true
          this.clearAllHighlights() // Clean up any orphaned highlights
        }
      },
      [CayuMessageTypes.BROWSER_PING]: async () => {
        // 1. Check if there are any blocking errors (severity: 'error') - report immediately
        // Warnings (e.g. React dev warnings) flow through BROWSER_RESULTS as informational
        const hasBlockingErrors = this.errorStore.some(e => e.severity === 'error')
        const errorDialog = document.getElementById('cayu-error-dialog')
        const hasVisibleErrors = !!errorDialog

        if (hasBlockingErrors || hasVisibleErrors) {
          // Report errors immediately - don't reload (that loses the error state)
          // Claude can explicitly reload if it wants to verify a fix
          const errorSummary = this.formatStoredErrors() ||
                              (hasVisibleErrors ? this.extractErrorFromDialog(errorDialog!) : 'Error dialog visible')
          console.log('[BrowserUseAgent] PING with errors, reporting:', errorSummary.slice(0, 100))
          sendToParent(CayuMessageTypes.BROWSER_PONG, {
            timestamp: Date.now(),
            healthy: false,
            error: errorSummary,
            errorType: 'STORED_ERRORS'
          })
          return
        }

        // 2. No errors, check for error overlays (fallback if error wasn't captured via event)
        const errorOverlay = this.checkForErrorDialog()
        if (errorOverlay) {
          console.log('[BrowserUseAgent] Received ping, error overlay detected')
          sendToParent(CayuMessageTypes.BROWSER_PONG, {
            timestamp: Date.now(),
            healthy: false,
            error: errorOverlay,
            errorType: 'OVERLAY'
          })
          return
        }

        // 3. Check React initialization (page blank = needs reload)
        // TanStack Router stores state, or check if app content exists
        // #root = Django/React, #app = Inertia, [data-page] = Inertia page marker
        const appContent = document.querySelector('#root, #app, main, [data-page]')
        const isHealthy = !!(appContent && appContent.children.length > 0)
        console.log('[BrowserUseAgent] Received ping, sending pong. Healthy:', isHealthy)
        sendToParent(CayuMessageTypes.BROWSER_PONG, {
          timestamp: Date.now(),
          healthy: isHealthy,
          error: isHealthy ? null : 'PAGE_BLANK',
          errorType: isHealthy ? null : 'BLANK_PAGE'
        })
      },
    })
  }

  /**
   * Check for error dialogs that existed before we initialized
   * (errors that occurred during page load before listener was ready)
   */
  private captureExistingErrors(): void {
    // Check for cayu-error-dialog (from error-dialog.ts or overlay-injector.ts)
    const errorDialog = document.getElementById('cayu-error-dialog')
    if (errorDialog) {
      // Get error message from the #cayu-error-message element, or fall back to first content <p>
      const errorMsg = document.getElementById('cayu-error-message')
      const errorText = errorMsg?.textContent?.trim() ||
                       errorDialog.querySelector('.content p, [style*="background:#fef2f2"] p')?.textContent?.trim()
      if (errorText && errorText !== 'An error occurred') {
        console.log('[BrowserUseAgent] Capturing existing error from dialog:', errorText.slice(0, 100))
        this.addErrorToStore({
          message: errorText.slice(0, 2000),
          timestamp: Date.now(),
          type: 'existing_dialog',
          severity: 'error'
        })
      }
    }

    // Check for vite-error-overlay (native Vite overlay, shouldn't exist if overlay-injector worked)
    const viteOverlay = document.querySelector('vite-error-overlay')
    if (viteOverlay) {
      const shadowRoot = (viteOverlay as HTMLElement).shadowRoot
      const errorText = shadowRoot?.querySelector('.message-body')?.textContent?.trim() ||
                       shadowRoot?.textContent?.trim() ||
                       'Vite error (details in overlay)'
      console.log('[BrowserUseAgent] Capturing existing Vite error:', errorText.slice(0, 100))
      this.addErrorToStore({
        message: errorText.slice(0, 2000),
        timestamp: Date.now(),
        type: 'vite_overlay',
        severity: 'error'
      })
    }
  }

  /**
   * Extract error message from cayu-error-dialog element
   */
  private extractErrorFromDialog(dialog: HTMLElement): string {
    const errorMsg = dialog.querySelector('#cayu-error-message')
    const errorText = errorMsg?.textContent?.trim() ||
                     dialog.querySelector('.content p, [style*="background:#fef2f2"] p')?.textContent?.trim()
    return errorText && errorText !== 'An error occurred' ? errorText : 'Error dialog visible'
  }

  /**
   * Extract file path from error message or source for deduplication
   */
  private extractFileFromMessage(message: string, source?: string): string | null {
    // Try source first
    if (source) {
      const sourceMatch = source.match(/([^/]+\.[tj]sx?)/)
      if (sourceMatch) return sourceMatch[1]
    }

    // Try to extract from message - common patterns
    const patterns = [
      /\/([^/\s]+\.[tj]sx?):/,           // /path/file.tsx:
      /\/([^/\s]+\.[tj]sx?)\./,          // /path/file.tsx. (period after, like "Failed to reload /pages/Show.tsx. This could...")
      /\/([^/\s]+\.[tj]sx?)\s/,          // /path/file.tsx (space after)
      /reload\s+\/[^.]+\/([^/\s.]+\.[tj]sx?)/, // reload /pages/Tasks/Show.tsx
    ]

    for (const pattern of patterns) {
      const match = message.match(pattern)
      if (match) return match[1]
    }

    return null
  }

  /**
   * Add error to store with deduplication
   * If duplicate found, keeps the more detailed (longer) error
   * Returns true if error was added/replaced, false if skipped
   */
  private addErrorToStore(error: StoredError): boolean {
    const errorFile = this.extractFileFromMessage(error.message)

    // Find duplicate index if exists
    const duplicateIndex = this.errorStore.findIndex(e => {
      // Same file - always deduplicate regardless of timing
      if (errorFile) {
        const existingFile = this.extractFileFromMessage(e.message)
        if (existingFile && existingFile === errorFile) return true
      }

      // For non-file-based deduplication, only check recent errors (within 2 seconds)
      if (Date.now() - e.timestamp >= 2000) return false

      // Exact message match
      if (e.message === error.message) return true

      // One message contains the other
      if (e.message.includes(error.message) || error.message.includes(e.message)) return true

      return false
    })

    if (duplicateIndex !== -1) {
      const existing = this.errorStore[duplicateIndex]
      // Keep the more detailed error (longer message = more context)
      if (error.message.length > existing.message.length) {
        console.log('[BrowserUseAgent] Replacing with more detailed error:', error.message.slice(0, 100))
        this.errorStore[duplicateIndex] = error
        return true
      }
      console.log('[BrowserUseAgent] Skipping duplicate (existing has more detail):', error.message.slice(0, 100))
      return false
    }

    this.errorStore.push(error)
    console.log('[BrowserUseAgent] Stored error:', error.message.slice(0, 100), `(${this.errorStore.length} total)`)
    return true
  }

  private setupErrorListener(): void {
    console.log('[BrowserUseAgent] Setting up error listener')
    window.addEventListener('frontend-error', ((event: CustomEvent) => {
      const detail = event.detail
      const message = detail.message || 'Unknown error'

      console.log('[BrowserUseAgent] Received frontend-error event:', detail)
      this.addErrorToStore({
        message,
        stack: detail.stack,
        timestamp: Date.now(),
        type: detail.type || 'unknown',
        severity: detail.severity || 'error'
      })
    }) as EventListener)
  }

  /**
   * Listen for HMR success to clear error store
   * When code is fixed and HMR applies, errors are no longer relevant
   */
  private setupHMRListener(): void {
    if (import.meta.hot) {
      import.meta.hot.on('vite:beforeUpdate', () => {
        if (this.errorStore.length > 0) {
          console.log('[BrowserUseAgent] HMR update, clearing error store')
          this.errorStore = []
        }
      })

      import.meta.hot.on('vite:beforeFullReload', () => {
        this.errorStore = []
      })
    }
  }

  /**
   * Format stored errors for ping response
   * Single error: return full message with stack (filtered)
   * Multiple errors: return summary with all messages
   */
  private formatStoredErrors(): string {
    if (this.errorStore.length === 0) return ''

    if (this.errorStore.length === 1) {
      const err = this.errorStore[0]
      let result = err.message
      // Only include stack if it points to user code (not parser internals)
      const userStack = this.filterStackToUserCode(err.stack)
      if (userStack) {
        result += '\n\nStack:\n' + userStack
      }
      return result.slice(0, 2000)
    }

    // Multiple errors - show summary
    let result = `${this.errorStore.length} errors detected:\n\n`
    for (const err of this.errorStore) {
      result += `• ${err.message}\n`
    }

    // Add stack of first error for context (filtered to user code)
    const userStack = this.filterStackToUserCode(this.errorStore[0].stack)
    if (userStack) {
      result += `\nFirst error stack:\n${userStack}`
    }

    return result.slice(0, 3000)
  }

  /**
   * Filter stack trace to only show user code lines
   * Returns null if no user code found (parser internals aren't helpful)
   */
  private filterStackToUserCode(stack?: string): string | null {
    if (!stack) return null

    const lines = stack.split('\n')
    const userCodeLines = lines.filter(line => {
      // Keep lines that reference app/frontend (user code)
      if (line.includes('/web/src/')) return true
      // Skip node_modules (parser internals, library code)
      if (line.includes('node_modules')) return false
      // Skip internal babel/vite lines
      if (line.includes('@babel/') || line.includes('vite/')) return false
      return false
    })

    // If no user code found, stack isn't helpful
    if (userCodeLines.length === 0) return null

    return userCodeLines.slice(0, 5).join('\n') // Max 5 lines
  }

  /**
   * Intercept fetch requests to capture network errors
   */
  private interceptNetworkErrors(): void {
    const originalFetch = window.fetch
    window.fetch = async (...args) => {
      const [input, init] = args
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = init?.method || 'GET'

      try {
        const response = await originalFetch(...args)

        // Capture non-ok responses (4xx, 5xx)
        if (!response.ok) {
          const body = await response.clone().text()
          this.networkErrors.push({
            url,
            status: response.status,
            body: body.slice(0, 1000), // Truncate large responses
            method,
          })
        }

        return response
      } catch (error) {
        // Capture network failures
        this.networkErrors.push({
          url,
          status: 0,
          body: error instanceof Error ? error.message : 'Network error',
          method,
        })
        throw error
      }
    }
  }

  /**
   * Intercept console.error to capture Vite errors
   */
  private interceptViteErrors(): void {
    const originalConsoleError = console.error
    const agent = this

    console.error = function(...args: unknown[]) {
      // Always call original first
      originalConsoleError.apply(console, args)

      // Convert args to string for analysis
      const message = args.map(arg => {
        if (arg instanceof Error) {
          return `${arg.name}: ${arg.message}\n${arg.stack || ''}`
        }
        if (typeof arg === 'object' && arg !== null) {
          try {
            return JSON.stringify(arg)
          } catch {
            return String(arg)
          }
        }
        return String(arg)
      }).join(' ')

      // Check if it's a Vite error
      const viteError = parseViteError(message)
      if (viteError) {
        agent.viteErrors.push(viteError)
        console.log('[BrowserUseAgent] Captured Vite error:', viteError.type, viteError.file)
      }
    }
  }

  /**
   * Execute a sequence of browser commands
   * @param includeScreenshot - Whether to capture a screenshot after commands (default: false to save costs)
   */
  private async executeCommands(sessionId: string, commands: BrowserCommand[], includeScreenshot?: boolean): Promise<void> {
    if (this.isExecuting) {
      console.warn('[BrowserUseAgent] Already executing commands, ignoring new request')
      return
    }

    this.isExecuting = true
    this.currentSessionId = sessionId
    this.cancelled = false
    this.networkErrors = [] // Clear previous errors
    this.viteErrors = [] // Clear previous Vite errors
    this.errorStore = [] // Clear previous stored errors

    console.log('[BrowserUseAgent] Executing commands:', commands)

    const results: CommandResult[] = []

    for (let i = 0; i < commands.length; i++) {
      if (this.cancelled) {
        results.push({
          step: i,
          action: commands[i].action,
          success: false,
          error: 'Cancelled by user',
        })
        break
      }

      const command = commands[i]

      // Send progress update
      sendToParent(CayuMessageTypes.BROWSER_ACTION_PROGRESS, {
        sessionId,
        action: command.action,
        step: i,
        total: commands.length,
      })

      const result = await this.executeCommand(command, i)
      results.push(result)

      // Stop on first failure unless continueOnError is set
      if (!result.success && !command.continueOnError) {
        break
      }
    }

    // Clear any remaining highlights before finishing
    this.clearAllHighlights()

    // Capture screenshot only if explicitly requested (default: false to save costs)
    // Skip if error dialog showing - causes html2canvas conflicts
    let screenshot: string | undefined
    if (includeScreenshot) {
      const hasErrorDialog = document.getElementById('cayu-error-dialog') ||
                             document.getElementById('cayu-django-error-dialog') ||
                             document.querySelector('vite-error-overlay')
      if (!hasErrorDialog) {
        try {
          screenshot = await this.captureScreenshot()
        } catch (err) {
          console.warn('[BrowserUseAgent] Failed to capture screenshot:', err)
        }
      }
    }

    // Send results back to parent
    sendToParent(CayuMessageTypes.BROWSER_RESULTS, {
      sessionId,
      results,
      errors: {
        frontend: this.errorStore.length > 0 ? this.errorStore : undefined,
        network: this.networkErrors,
        vite: this.viteErrors,
        hint: 'Check web/log/vite_build_errors.json for frontend errors and backend/logs/django.log for backend errors',
      },
      screenshot,
    })

    this.isExecuting = false
    this.currentSessionId = null
  }

  /**
   * Execute a single browser command
   */
  private async executeCommand(command: BrowserCommand, step: number): Promise<CommandResult> {
    const timeout = command.timeout || 5000

    try {
      let result: CommandResult

      switch (command.action) {
        case 'click':
          result = await this.click(command.selector!, step)
          break
        case 'type':
          result = await this.type(command.selector || '', command.text!, step)
          break
        case 'clear':
          result = await this.clear(command.selector!, step)
          break
        case 'select':
          result = await this.select(command.selector!, command.value!, step)
          break
        case 'waitFor':
          result = await this.waitFor(command.selector!, timeout, step)
          break
        case 'navigate':
          result = await this.navigate(command.path!, step)
          break
        case 'getElements':
          result = await this.getElements(command.selector!, step)
          break
        case 'getValue':
          result = await this.getValue(command.selector!, step)
          break
        case 'isVisible':
          result = await this.isVisible(command.selector!, step)
          break
        case 'hover':
          result = await this.hover(command.selector!, step)
          break
        case 'scrollTo':
          result = await this.scrollTo(command.selector!, step)
          break
        case 'screenshot':
          result = {
            step,
            action: 'screenshot',
            success: true,
            value: await this.captureScreenshot(),
          }
          break
        case 'getPageInfo':
          result = {
            step,
            action: 'getPageInfo',
            success: true,
            uiState: {
              url: window.location.pathname + window.location.search,
              title: document.title,
              openOverlays: this.getOpenOverlays(),
            },
            // Include available data-cayu selectors for reliable element targeting
            elements: this.getDataCayuElements(),
            // Check for error boundaries
            error: this.getErrorBoundaryMessage(),
            // Check for form validation errors
            validationErrors: this.getFormValidationErrors(),
          }
          break
        case 'reload':
          // Hard reload in headless mode (picks up new routes, clears module cache)
          // Soft reload in iframe mode (preserves user state)
          try {
            if (this.headless) {
              window.location.reload()
              await this.sleep(1000)
            } else {
              const queryClient = (window as any).__cayuQueryClient
              const router = (window as any).__cayuRouter

              let reloaded = false
              if (queryClient?.invalidateQueries) {
                await queryClient.invalidateQueries()
                reloaded = true
              }
              if (router?.invalidate) {
                await router.invalidate()
                reloaded = true
              }
              if (!reloaded) {
                window.location.reload()
              }
              await this.sleep(300)
            }
            result = {
              step,
              action: 'reload',
              success: true,
            }
          } catch (err) {
            result = {
              step,
              action: 'reload',
              success: false,
              error: `Reload failed: ${err instanceof Error ? err.message : String(err)}`,
            }
          }
          break
        case 'setViewport':
          // Send message to parent to resize the iframe
          sendToParent(CayuMessageTypes.SET_VIEWPORT, {
            viewport: command.viewport || 'desktop',
          })
          await this.sleep(500) // Wait for resize
          result = {
            step,
            action: 'setViewport',
            success: true,
            value: command.viewport || 'desktop',
          }
          break
        case 'uploadFile':
          result = await this.uploadFile(command.selector!, command.fileName || 'test-file.png', command.mimeType, step)
          break
        default:
          result = {
            step,
            action: command.action,
            success: false,
            error: `Unknown action: ${command.action}`,
          }
      }

      // Check for error dialog after every successful action
      // Uses MutationObserver to catch async errors (API failures, permission errors, etc.)
      if (result.success) {
        const errorAfterAction = await this.waitForErrorDialog(150)
        if (errorAfterAction) {
          return { ...result, success: false, error: errorAfterAction }
        }
      }

      return result
    } catch (error) {
      return {
        step,
        action: command.action,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Check if an element is natively interactive (clickable)
   */
  private isInteractiveElement(element: HTMLElement): boolean {
    // Interactive HTML tags
    const interactiveTags = ['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA']
    if (interactiveTags.includes(element.tagName)) return true

    // Interactive ARIA roles
    const role = element.getAttribute('role')
    const interactiveRoles = ['button', 'link', 'menuitem', 'option', 'tab', 'checkbox', 'radio', 'switch', 'slider']
    if (role && interactiveRoles.includes(role)) return true

    // Elements with tabindex are interactive
    const tabindex = element.getAttribute('tabindex')
    if (tabindex && tabindex !== '-1') return true

    // Elements with onclick handler
    if (element.onclick) return true

    return false
  }

  /**
   * Normalize selector to handle underscore/hyphen variants
   * Claude might use in_progress but the DOM has in-progress (slugified)
   */
  private normalizeSelector(selector: string): string[] {
    const variants = [selector]

    // For data-cayu selectors, try both underscore and hyphen variants
    if (selector.includes('[data-cayu=')) {
      const withHyphens = selector.replace(/_/g, '-')
      const withUnderscores = selector.replace(/-/g, '_')
      if (withHyphens !== selector) variants.push(withHyphens)
      if (withUnderscores !== selector) variants.push(withUnderscores)
    }

    return variants
  }

  /**
   * Find element by selector (supports CSS selectors and text content)
   */
  private findElement(selector: string): HTMLElement | null {
    // Deduplicate data-cayu selectors before searching
    // This ensures unique selectors even after navigation mid-command-batch
    if (selector.startsWith('[data-cayu=')) {
      this.deduplicateSelectors()
    }

    // Try selector variants (handles underscore vs hyphen mismatch)
    const selectorVariants = this.normalizeSelector(selector)

    // Handle :contains() and :has-text() pseudo-selectors (jQuery/Playwright style, not native CSS)
    // Pattern: selector:contains('text') or selector:has-text('text')
    const containsMatch = selector.match(/^(.+?):(contains|has-text)\(['"](.+?)['"]\)$/)
    if (containsMatch) {
      const [, baseSelector, , searchText] = containsMatch
      const candidates = document.querySelectorAll<HTMLElement>(baseSelector)
      // First pass: prefer EXACT text match (avoids "Create" matching "Create Task")
      for (const el of candidates) {
        if (el.textContent?.trim() === searchText) {
          console.log(`[BrowserUseAgent] Found element with EXACT text '${searchText}'`)
          return el
        }
      }
      // Second pass: fall back to contains match
      for (const el of candidates) {
        if (el.textContent?.includes(searchText)) {
          console.log(`[BrowserUseAgent] Found element containing text '${searchText}'`)
          return el
        }
      }
      // No match found, fall through to other methods
    }

    // Handle text/Something syntax (Cayu-style, e.g., "text/Create New Task")
    const textSlashMatch = selector.match(/^text\/(.+)$/i)
    if (textSlashMatch) {
      const searchText = textSlashMatch[1]
      const interactiveElements = document.querySelectorAll<HTMLElement>(
        'button, a, [role="button"], [role="link"], [role="menuitem"], [role="option"], input[type="submit"], [data-cayu]'
      )
      for (const el of interactiveElements) {
        if (el.textContent?.toLowerCase().includes(searchText.toLowerCase())) {
          console.log(`[BrowserUseAgent] Found element with text/'${searchText}'`)
          return el
        }
      }
      // Fall through to other methods
    }

    // Handle Playwright's text=... selector (finds elements containing text)
    // Pattern: text=Button Text or text="Button Text"
    const textMatch = selector.match(/^text=["']?(.+?)["']?$/)
    if (textMatch) {
      const searchText = textMatch[1]
      const interactiveElements = document.querySelectorAll<HTMLElement>(
        'button, a, [role="button"], [role="link"], [role="menuitem"], [role="option"], input[type="submit"]'
      )
      for (const el of interactiveElements) {
        if (el.textContent?.includes(searchText)) {
          console.log(`[BrowserUseAgent] Found element with text='${searchText}'`)
          return el
        }
      }
      // Fall through to other methods
    }

    // Handle Playwright's >> nth=N selector (get Nth matching element)
    // Pattern: selector >> nth=0 or selector >> nth=4
    const nthMatch = selector.match(/^(.+?)\s*>>\s*nth=(\d+)$/)
    if (nthMatch) {
      const [, baseSelector, nthIndex] = nthMatch
      const index = parseInt(nthIndex, 10)
      const elements = document.querySelectorAll<HTMLElement>(baseSelector)
      if (elements.length > index) {
        console.log(`[BrowserUseAgent] Found element at index ${index} of '${baseSelector}'`)
        return elements[index]
      }
      // Fall through to other methods
    }

    // Try standard CSS selector first (with underscore/hyphen variants)
    for (const selectorVariant of selectorVariants) {
      try {
        let element = document.querySelector<HTMLElement>(selectorVariant)

        // Handle scoped data-cayu selectors like "[role='dialog'] [data-cayu='Button:sign-in']"
        // After deduplication, the actual attribute might be "Button:sign-in:0" or "Button:sign-in:1"
        if (!element && selectorVariant.includes('[data-cayu=')) {
          const scopeMatch = selectorVariant.match(/^(.+)\s+\[data-cayu=['"]?([^'"\]]+)['"]?\]$/)
          if (scopeMatch) {
            const [, scopeSelector, cayuValue] = scopeMatch
            const scopeElement = document.querySelector<HTMLElement>(scopeSelector)
            if (scopeElement) {
              // Look for exact match or indexed variants within scope
              element = scopeElement.querySelector<HTMLElement>(`[data-cayu="${cayuValue}"]`) ||
                        scopeElement.querySelector<HTMLElement>(`[data-cayu^="${cayuValue}:"]`)
              if (element) {
                console.log(`[BrowserUseAgent] Found scoped element with indexed selector`)
              }
            }
          }
        }

        if (element) {
          if (selectorVariant !== selector) {
            console.log(`[BrowserUseAgent] Found element using normalized selector: ${selectorVariant}`)
          }
          // Check if element is interactive
          const isInteractive = this.isInteractiveElement(element)

          // If not interactive, look for an interactive child
          if (!isInteractive) {
            const interactiveChild = element.querySelector<HTMLElement>(
              'button, a, input, select, textarea, [role="button"], [role="option"], [role="menuitem"], [role="link"], [tabindex="0"]'
            )
            if (interactiveChild) {
              console.log(`[BrowserUseAgent] Found ${element.tagName}, using interactive child: ${interactiveChild.tagName}`)
              return interactiveChild
            }
          }
          return element
        }
      } catch {
        // Invalid CSS selector, try next variant or fall through to smart fallbacks
      }
    }

    // Smart fallback for data-cayu selectors that weren't found
    const cayuMatch = selector.match(/\[data-cayu=['"]?([^'":\]]+):([^'":\]]+)['"]?\]/)
    if (cayuMatch) {
      const [, componentType, context] = cayuMatch
      const contextLower = context.toLowerCase().replace(/-/g, ' ')
      // Extract keywords for fuzzy matching (e.g., "select-status" → ["select", "status"])
      const contextKeywords = contextLower.split(' ').filter(k => k.length > 2)

      // SelectTrigger: look for combobox with matching placeholder text nearby
      if (componentType === 'SelectTrigger') {
        const comboboxes = document.querySelectorAll<HTMLElement>('[role="combobox"]')
        for (const cb of comboboxes) {
          // Check multiple sources for matching text
          const text = cb.textContent?.toLowerCase() || ''
          const placeholder = cb.querySelector('[data-placeholder]')?.textContent?.toLowerCase() || ''
          const ariaLabel = cb.getAttribute('aria-label')?.toLowerCase() || ''
          const allText = `${text} ${placeholder} ${ariaLabel}`

          // Try exact match first
          if (allText.includes(contextLower)) {
            console.log(`[BrowserUseAgent] SelectTrigger fallback: found combobox with matching text "${context}"`)
            return cb
          }

          // Try keyword matching (e.g., "status" in "Select a status")
          const keywordMatch = contextKeywords.every(keyword => allText.includes(keyword))
          if (keywordMatch && contextKeywords.length > 0) {
            console.log(`[BrowserUseAgent] SelectTrigger fallback: found combobox with keyword match "${context}"`)
            return cb
          }
        }
        // If only one combobox, use it (common case: single select on form)
        if (comboboxes.length === 1) {
          console.log(`[BrowserUseAgent] SelectTrigger fallback: using only combobox on page`)
          return comboboxes[0]
        }
      }

      // Button/Link: look for element with matching text content
      if (componentType === 'Button' || componentType === 'Link') {
        const role = componentType === 'Button' ? 'button' : 'link'
        const elements = document.querySelectorAll<HTMLElement>(`button, a, [role="${role}"]`)
        for (const el of elements) {
          if (el.textContent?.toLowerCase().includes(contextLower)) {
            console.log(`[BrowserUseAgent] ${componentType} fallback: found by text "${context}"`)
            return el
          }
        }
      }

      // MenuItem: look in menu items
      if (componentType === 'MenuItem') {
        const menuItems = document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')
        for (const el of menuItems) {
          if (el.textContent?.toLowerCase().includes(contextLower)) {
            console.log(`[BrowserUseAgent] MenuItem fallback: found by text "${context}"`)
            return el
          }
        }
      }

      // SelectItem: look in select options (Radix Select uses role="option")
      if (componentType === 'SelectItem') {
        const options = document.querySelectorAll<HTMLElement>('[role="option"]')
        for (const el of options) {
          const text = el.textContent?.toLowerCase() || ''
          const value = el.getAttribute('data-value')?.toLowerCase() || ''
          if (text.includes(contextLower) || value.includes(contextLower)) {
            console.log(`[BrowserUseAgent] SelectItem fallback: found option "${context}"`)
            return el
          }
        }
      }
    }

    // Fallback: find by text content in interactive elements
    const textLower = selector.toLowerCase()
    const interactiveElements = document.querySelectorAll<HTMLElement>(
      'button, a, [role="button"], [role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="listitem"], [role="gridcell"], [data-radix-collection-item], input[type="submit"], input[type="button"]'
    )
    for (const el of interactiveElements) {
      if (el.textContent?.toLowerCase().includes(textLower)) {
        return el
      }
    }

    return null
  }

  /**
   * Highlight an element before interacting with it (neon glow effect)
   */
  private highlightElement(element: HTMLElement): () => void {
    // Inject keyframes if not already present
    if (!document.getElementById('cayu-highlight-styles')) {
      const style = document.createElement('style')
      style.id = 'cayu-highlight-styles'
      style.textContent = `
        @keyframes cayu-neon-pulse {
          0%, 100% {
            box-shadow: 0 0 5px #0ff, 0 0 10px #0ff, 0 0 20px #0ff, 0 0 40px #0ff;
          }
          50% {
            box-shadow: 0 0 10px #0ff, 0 0 20px #0ff, 0 0 40px #0ff, 0 0 60px #0ff, 0 0 80px #0ff;
          }
        }
      `
      document.head.appendChild(style)
    }

    // Store original styles
    const originalStyles = {
      outline: element.style.outline,
      outlineOffset: element.style.outlineOffset,
      boxShadow: element.style.boxShadow,
      animation: element.style.animation,
      zIndex: element.style.zIndex,
      position: element.style.position,
    }

    // Apply neon glow effect
    element.style.outline = '2px solid #0ff'
    element.style.outlineOffset = '3px'
    element.style.boxShadow = '0 0 5px #0ff, 0 0 10px #0ff, 0 0 20px #0ff, 0 0 40px #0ff'
    element.style.animation = 'cayu-neon-pulse 0.8s ease-in-out infinite'
    element.style.zIndex = '9999'
    if (getComputedStyle(element).position === 'static') {
      element.style.position = 'relative'
    }

    // Create cleanup function
    const cleanup = () => {
      element.style.outline = originalStyles.outline
      element.style.outlineOffset = originalStyles.outlineOffset
      element.style.boxShadow = originalStyles.boxShadow
      element.style.animation = originalStyles.animation
      element.style.zIndex = originalStyles.zIndex
      element.style.position = originalStyles.position
      // Remove from tracking
      this.highlightCleanups.delete(element)
    }

    // Track this cleanup for session end/cancel
    this.highlightCleanups.set(element, cleanup)

    return cleanup
  }

  /**
   * Clear all active highlights - called on session end or cancel
   * Prevents orphaned neon glow effects after browser testing
   */
  private clearAllHighlights(): void {
    for (const cleanup of this.highlightCleanups.values()) {
      try {
        cleanup()
      } catch {
        // Element may have been removed from DOM, ignore
      }
    }
    this.highlightCleanups.clear()
  }

  /**
   * Click an element
   */
  private async click(selector: string, step: number): Promise<CommandResult> {
    const element = this.findElement(selector)
    if (!element) {
      return {
        step,
        action: 'click',
        success: false,
        error: `Element not found: ${selector}`,
      }
    }

    // Capture overlay state BEFORE click to detect new overlays
    const overlaysBefore = this.getOpenOverlayElements()

    const cleanup = this.highlightElement(element)

    // Scroll element into view and pause so user can see the neon highlight
    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    await this.sleep(600)

    // Simulate full mouse click sequence for compatibility with Radix UI
    // Radix components (dropdowns, dialogs) listen on pointerdown, not click
    // Real click sequence: pointerdown → mousedown → pointerup → mouseup → click
    element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }))
    element.click()

    // Wait for UI to stabilize after click (dropdowns, modals, portals, etc.)
    // Radix UI components render in portals with animations - need time to settle
    await this.sleep(300)
    cleanup()

    // Capture UI state after click
    const uiState = this.captureUIState(element)

    // Check for new overlays and get their selectors
    const newOverlaySelectors = this.getNewOverlaySelectors(overlaysBefore)

    const result: CommandResult = {
      step,
      action: 'click',
      success: true,
      element: this.getElementDescription(element),
      uiState,
    }

    // Only include newOverlaySelectors if there are any
    if (newOverlaySelectors.length > 0) {
      result.newOverlaySelectors = newOverlaySelectors
    }

    return result
  }

  /**
   * Type text into an input element
   */
  private async type(selector: string, text: string, step: number): Promise<CommandResult> {
    const element = (selector
      ? this.findElement(selector)
      : document.activeElement) as HTMLInputElement | HTMLTextAreaElement | null
    if (!element || element === document.body) {
      return {
        step,
        action: 'type',
        success: false,
        error: selector ? `Element not found: ${selector}` : 'No element focused — provide a selector or click an input first',
      }
    }

    if (!('value' in element)) {
      return {
        step,
        action: 'type',
        success: false,
        error: `Element is not an input: ${selector}`,
      }
    }

    const cleanup = this.highlightElement(element)

    // Focus the element
    element.focus()
    await this.sleep(50)

    // Get the native value setter (required for React to detect changes)
    const isTextArea = element instanceof HTMLTextAreaElement
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      isTextArea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
      'value'
    )?.set

    // Clear existing value first (like Playwright's fill() - replaces instead of appends)
    // This prevents issues where typing "1200" into a field with "1" would result in "11200"
    let currentValue = ''
    for (const char of text) {
      if (this.cancelled) break
      currentValue += char

      // Use native setter to trigger React's change detection
      if (nativeInputValueSetter) {
        nativeInputValueSetter.call(element, currentValue)
      } else {
        element.value = currentValue
      }

      // Dispatch proper InputEvent (not just Event)
      element.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: char,
      }))

      await this.sleep(30) // Typing speed
    }

    // Trigger change event for form libraries
    element.dispatchEvent(new Event('change', { bubbles: true }))

    await this.sleep(100)
    cleanup()

    return {
      step,
      action: 'type',
      success: true,
      element: this.getElementDescription(element),
      value: text,
    }
  }

  /**
   * Clear an input element
   */
  private async clear(selector: string, step: number): Promise<CommandResult> {
    const element = this.findElement(selector) as HTMLInputElement | HTMLTextAreaElement | null
    if (!element) {
      return {
        step,
        action: 'clear',
        success: false,
        error: `Element not found: ${selector}`,
      }
    }

    if (!('value' in element)) {
      return {
        step,
        action: 'clear',
        success: false,
        error: `Element is not an input: ${selector}`,
      }
    }

    // Get the native value setter (required for React to detect changes)
    const isTextArea = element instanceof HTMLTextAreaElement
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      isTextArea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
      'value'
    )?.set

    // Use native setter to trigger React's change detection
    if (nativeInputValueSetter) {
      nativeInputValueSetter.call(element, '')
    } else {
      element.value = ''
    }

    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
    element.dispatchEvent(new Event('change', { bubbles: true }))

    return {
      step,
      action: 'clear',
      success: true,
      element: this.getElementDescription(element),
    }
  }

  /**
   * Select an option in a select element
   */
  private async select(selector: string, value: string, step: number): Promise<CommandResult> {
    const element = this.findElement(selector) as HTMLSelectElement | null
    if (!element) {
      return {
        step,
        action: 'select',
        success: false,
        error: `Element not found: ${selector}`,
      }
    }

    if (element.tagName !== 'SELECT') {
      return {
        step,
        action: 'select',
        success: false,
        error: `Element is not a select: ${selector}`,
      }
    }

    const cleanup = this.highlightElement(element)

    // Find option by value or text
    let optionFound = false
    for (const option of element.options) {
      if (option.value === value || option.textContent?.toLowerCase() === value.toLowerCase()) {
        element.value = option.value
        optionFound = true
        break
      }
    }

    if (!optionFound) {
      cleanup()
      return {
        step,
        action: 'select',
        success: false,
        error: `Option not found: ${value}`,
      }
    }

    element.dispatchEvent(new Event('change', { bubbles: true }))

    await this.sleep(100)
    cleanup()

    return {
      step,
      action: 'select',
      success: true,
      element: this.getElementDescription(element),
      value,
      uiState: this.captureUIState(element),
    }
  }

  /**
   * Wait for an element to appear
   */
  private async waitFor(selector: string, timeout: number, step: number): Promise<CommandResult> {
    const startTime = Date.now()

    while (Date.now() - startTime < timeout) {
      if (this.cancelled) {
        return {
          step,
          action: 'waitFor',
          success: false,
          error: 'Cancelled by user',
        }
      }

      const element = this.findElement(selector)
      if (element) {
        return {
          step,
          action: 'waitFor',
          success: true,
          element: this.getElementDescription(element),
        }
      }

      await this.sleep(100)
    }

    return {
      step,
      action: 'waitFor',
      success: false,
      error: `Timeout waiting for element: ${selector}`,
    }
  }

  /**
   * Wait for React app to be ready (content rendered)
   * Returns true if ready, false if timeout
   */
  private async waitForReactApp(timeout: number = 5000): Promise<boolean> {
    const startTime = Date.now()
    while (Date.now() - startTime < timeout) {
      // Check if React app has rendered content
      const appContent = document.querySelector('#root, #app, main, [data-page]')
      if (appContent && appContent.children.length > 0) {
        return true
      }
      await this.sleep(100)
    }
    return false
  }

  /**
   * Navigate to a path (uses TanStack Router via window.__cayuRouter)
   *
   * The starter-base exposes the TanStack Router instance on window.__cayuRouter
   * for programmatic navigation from the SDK.
   */
  private async navigate(path: string, step: number): Promise<CommandResult> {
    // Wait for React app to be ready
    const appReady = await this.waitForReactApp()
    if (!appReady) {
      return {
        step,
        action: 'navigate',
        success: false,
        error: 'React app not initialized (page may need reload)',
      }
    }

    const currentUrl = new URL(window.location.href)
    const targetUrl = new URL(path, currentUrl.origin)

    // External URL - use location.href directly
    if (targetUrl.origin !== currentUrl.origin) {
      window.location.href = targetUrl.href
      await this.sleep(500)
      return {
        step,
        action: 'navigate',
        success: true,
        value: path,
      }
    }

    // Internal navigation - use TanStack Router if available
    try {
      const router = (window as any).__cayuRouter

      if (router?.navigate) {
        // Use TanStack Router for SPA navigation
        await router.navigate({ to: targetUrl.pathname + targetUrl.search })
      } else {
        // Fallback to location.href if router not exposed
        console.warn('[BrowserUseAgent] __cayuRouter not found, falling back to location.href')
        window.location.href = targetUrl.pathname + targetUrl.search
      }

      // Wait for navigation to complete
      await this.sleep(300)

      // Check for signs of failed page load
      const loadError = this.checkPageLoadError()
      if (loadError) {
        return {
          step,
          action: 'navigate',
          success: false,
          error: loadError,
        }
      }

      return {
        step,
        action: 'navigate',
        success: true,
        value: path,
      }
    } catch (error) {
      return {
        step,
        action: 'navigate',
        success: false,
        error: `Navigation failed: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  /**
   * Check for error dialog
   * Called after every action to catch async errors
   */
  private checkForErrorDialog(): string | null {
    // Check for our custom cayu-error-dialog (from error-telemetry or overlay-injector)
    // This captures Vite errors, Django errors, uncaught exceptions, etc.
    const cayuDialog = document.getElementById('cayu-error-dialog')
    if (cayuDialog) {
      // Extract both the error message AND the stack trace
      // Message is in <p style="...white-space:pre-wrap">
      // Stack is in <pre> inside <details>
      const errorParagraph = cayuDialog.querySelector('p[style*="white-space:pre-wrap"]') ||
                             cayuDialog.querySelector('.text-destructive') ||
                             cayuDialog.querySelector('p')
      const stackPre = cayuDialog.querySelector('details pre')

      let errorText = ''
      if (errorParagraph) {
        errorText = errorParagraph.textContent?.trim() || 'Unknown error'
      }
      if (stackPre) {
        const stackText = stackPre.textContent?.trim()
        if (stackText) {
          errorText += '\n\nStack:\n' + stackText
        }
      }

      if (errorText) {
        // Limit to 2000 chars to avoid overwhelming responses
        return errorText.slice(0, 2000)
      }

      // Fallback to full dialog text if structure is different
      const fullText = cayuDialog.textContent?.trim() || 'Unknown error'
      return fullText.slice(0, 2000)
    }

    // NOTE: We intentionally do NOT treat generic alertdialogs as errors.
    // Confirmation dialogs (e.g., "Are you sure you want to delete?") use
    // role="alertdialog" but are NOT errors - they're valid UI interactions.
    // Only our specific error dialog (cayu-error-dialog) should be treated as an error.

    // Check for Django debug page (full-page error)
    const djangoError = this.checkFullPageDjangoError()
    if (djangoError) {
      return djangoError
    }

    return null
  }

  /**
   * Wait for an error dialog to appear using MutationObserver
   * Returns error message if dialog appears within timeout, null otherwise
   */
  private async waitForErrorDialog(timeout: number): Promise<string | null> {
    return new Promise((resolve) => {
      // Check immediately - error may already be present
      const existing = this.checkForErrorDialog()
      if (existing) {
        resolve(existing)
        return
      }

      // Watch for error dialog to appear in DOM
      const observer = new MutationObserver(() => {
        const error = this.checkForErrorDialog()
        if (error) {
          observer.disconnect()
          resolve(error)
        }
      })

      observer.observe(document.body, {
        childList: true,
        subtree: true,
      })

      // Timeout - no error dialog appeared, which is good
      setTimeout(() => {
        observer.disconnect()
        resolve(null)
      }, timeout)
    })
  }

  /**
   * Check if the page failed to load (error dialog, blank page, Django error, etc.)
   * Used specifically after navigation
   */
  private checkPageLoadError(): string | null {
    // Check for error dialogs
    const dialogError = this.checkForErrorDialog()
    if (dialogError) {
      return dialogError
    }

    // Check for full-page Django/Vite errors
    const fullPageError = this.checkFullPageDjangoError()
    if (fullPageError) {
      return fullPageError
    }

    // Check if body is essentially empty (failed to render)
    const mainContent = document.querySelector('main') || document.querySelector('#app') || document.body
    if (mainContent && mainContent.children.length === 0) {
      return `Page failed to load (blank). Likely a build error. Run: npm run build 2>&1 | tail -50`
    }

    return null
  }

  /**
   * Check for full-page Django errors (debug page with traceback)
   * These errors render as full HTML pages with yellow/orange styling
   */
  private checkFullPageDjangoError(): string | null {
    const bodyText = document.body?.innerText || ''

    // Use the vite-error-detector to parse Django page errors
    const djangoError = parseDjangoPageError(bodyText)
    if (djangoError) {
      // Also add to viteErrors array for inclusion in results
      this.viteErrors.push(djangoError)
      return `Django: ${djangoError.message}`
    }

    // Check for Django debug page indicators
    // Django debug pages have distinctive structure with #summary, .exception_value
    const h1 = document.querySelector('#summary, h1')
    if (h1?.textContent) {
      // Check for common Django error patterns
      const djangoPatterns = [
        /(\w+Error)\s+at\s+\//i,           // "NameError at /path/"
        /(\w+Exception)\s+at\s+\//i,       // "ValidationException at /path/"
        /Page not found/i,
        /Server Error \(500\)/i,
        /DoesNotExist/i,
        /ImproperlyConfigured/i,
        /OperationalError/i,
      ]

      for (const pattern of djangoPatterns) {
        if (pattern.test(h1.textContent) || pattern.test(bodyText)) {
          const errorMessage = document.querySelector('.exception_value, pre')?.textContent?.trim() || h1.textContent
          return `Django: ${errorMessage.slice(0, 500)}`
        }
      }
    }

    // Check for DRF error responses (JSON in page)
    if (bodyText.includes('"detail":') || bodyText.includes('"non_field_errors":')) {
      try {
        // Try to extract JSON error
        const jsonMatch = bodyText.match(/\{[^}]*"(?:detail|non_field_errors)"[^}]*\}/)
        if (jsonMatch) {
          const json = JSON.parse(jsonMatch[0])
          const message = json.detail || json.non_field_errors?.[0] || 'API Error'
          return `Django REST: ${message}`
        }
      } catch {
        // Not valid JSON, skip
      }
    }

    return null
  }

  /**
   * Get all elements matching a selector
   */
  private async getElements(selector: string, step: number): Promise<CommandResult> {
    const elements = document.querySelectorAll<HTMLElement>(selector)
    const descriptions = Array.from(elements).map(el => this.getElementDescription(el))

    return {
      step,
      action: 'getElements',
      success: true,
      elements: descriptions,
    }
  }

  /**
   * Get the value of an input element
   */
  private async getValue(selector: string, step: number): Promise<CommandResult> {
    const element = this.findElement(selector)
    if (!element) {
      return {
        step,
        action: 'getValue',
        success: false,
        error: `Element not found: ${selector}`,
      }
    }

    // Get value from input/select/textarea, or fall back to textContent
    const inputElement = element as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    const value = 'value' in inputElement ? String(inputElement.value) : (element.textContent || '')

    return {
      step,
      action: 'getValue',
      success: true,
      element: this.getElementDescription(element),
      value,
    }
  }

  /**
   * Check if an element is visible
   */
  private async isVisible(selector: string, step: number): Promise<CommandResult> {
    const element = this.findElement(selector)
    if (!element) {
      return {
        step,
        action: 'isVisible',
        success: true,
        visible: false,
      }
    }

    const rect = element.getBoundingClientRect()
    const style = window.getComputedStyle(element)

    const visible =
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      style.opacity !== '0'

    return {
      step,
      action: 'isVisible',
      success: true,
      visible,
      element: this.getElementDescription(element),
    }
  }

  /**
   * Hover over an element
   */
  private async hover(selector: string, step: number): Promise<CommandResult> {
    const element = this.findElement(selector)
    if (!element) {
      return {
        step,
        action: 'hover',
        success: false,
        error: `Element not found: ${selector}`,
      }
    }

    const cleanup = this.highlightElement(element)

    element.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))

    await this.sleep(300)
    cleanup()

    return {
      step,
      action: 'hover',
      success: true,
      element: this.getElementDescription(element),
    }
  }

  /**
   * Scroll to an element
   */
  private async scrollTo(selector: string, step: number): Promise<CommandResult> {
    const element = this.findElement(selector)
    if (!element) {
      return {
        step,
        action: 'scrollTo',
        success: false,
        error: `Element not found: ${selector}`,
      }
    }

    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    await this.sleep(300)

    return {
      step,
      action: 'scrollTo',
      success: true,
      element: this.getElementDescription(element),
    }
  }

  /**
   * Upload a synthetic file to a file input element
   * Generates a small placeholder file on-the-fly based on MIME type
   */
  private async uploadFile(selector: string, fileName: string, mimeType: string | undefined, step: number): Promise<CommandResult> {
    const element = this.findElement(selector) as HTMLInputElement | null
    if (!element) {
      return {
        step,
        action: 'uploadFile',
        success: false,
        error: `Element not found: ${selector}`,
      }
    }

    if (element.tagName !== 'INPUT' || element.type !== 'file') {
      return {
        step,
        action: 'uploadFile',
        success: false,
        error: `Element is not a file input: ${selector}`,
      }
    }

    // Infer MIME type from file extension if not provided
    const inferredMimeType = mimeType || this.inferMimeType(fileName)

    // Generate synthetic file content
    const fileContent = this.generateSyntheticFile(inferredMimeType)
    const file = new File([fileContent], fileName, { type: inferredMimeType })

    // Use DataTransfer to set files on the input
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(file)

    const cleanup = this.highlightElement(element)

    // Set files and dispatch events
    element.files = dataTransfer.files

    // Dispatch change event (React and other frameworks listen for this)
    element.dispatchEvent(new Event('change', { bubbles: true }))
    element.dispatchEvent(new Event('input', { bubbles: true }))

    await this.sleep(200)
    cleanup()

    return {
      step,
      action: 'uploadFile',
      success: true,
      element: this.getElementDescription(element),
      value: `${fileName} (${inferredMimeType}, ${fileContent.byteLength} bytes)`,
    }
  }

  /**
   * Infer MIME type from file extension
   */
  private inferMimeType(fileName: string): string {
    const ext = fileName.split('.').pop()?.toLowerCase() || ''
    const mimeTypes: Record<string, string> = {
      'png': 'image/png',
      'jpg': 'image/jpeg',
      'jpeg': 'image/jpeg',
      'gif': 'image/gif',
      'webp': 'image/webp',
      'svg': 'image/svg+xml',
      'pdf': 'application/pdf',
      'txt': 'text/plain',
      'json': 'application/json',
      'csv': 'text/csv',
      'doc': 'application/msword',
      'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'xls': 'application/vnd.ms-excel',
      'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }
    return mimeTypes[ext] || 'application/octet-stream'
  }

  /**
   * Generate synthetic file content based on MIME type
   * Creates visible test files for testing upload flows
   */
  private generateSyntheticFile(mimeType: string): ArrayBuffer {
    // For images, use canvas to generate a visible test image with "TEST" text
    if (mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp') {
      return this.generateTestImage(mimeType)
    }

    // SVG with visible "TEST" text
    const SVG_TEST = new TextEncoder().encode(
      `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
  <rect fill="#4a90d9" width="200" height="100"/>
  <text x="100" y="55" font-family="Arial, sans-serif" font-size="24" font-weight="bold" fill="white" text-anchor="middle">CAYU</text>
  <text x="100" y="80" font-family="Arial, sans-serif" font-size="12" fill="white" text-anchor="middle">Browser Automation</text>
</svg>`
    )

    // GIF with visible pattern (8x8 checkerboard)
    const GIF_CHECKERBOARD = new Uint8Array([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
      0x08, 0x00, 0x08, 0x00, // 8x8 pixels
      0x91, 0x00, 0x00, // Global color table flag, 4 colors
      0x4a, 0x90, 0xd9, // Color 0: Blue
      0xff, 0xff, 0xff, // Color 1: White
      0x00, 0x00, 0x00, // Color 2: Black (unused)
      0x00, 0x00, 0x00, // Color 3: Black (unused)
      0x21, 0xf9, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, // Graphics control
      0x2c, 0x00, 0x00, 0x00, 0x00, // Image descriptor
      0x08, 0x00, 0x08, 0x00, 0x00, // 8x8, no local color table
      0x02, 0x11, // LZW minimum code size, block size
      0x8c, 0x2d, 0x99, 0x87, 0x2a, 0x1c, 0xdc, 0x33, // Checkerboard pattern data
      0xa0, 0x02, 0x75, 0xec, 0x95, 0xfa, 0xa8, 0xde,
      0x60, 0x8c, 0x04, 0x91, 0x4c, 0x01,
      0x00, // Block terminator
      0x3b // GIF trailer
    ])

    // PDF with visible "CAYU Browser Automation" text
    const PDF_TEST = new TextEncoder().encode(
      `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/MediaBox[0 0 300 150]/Parent 2 0 R/Resources<</Font<</F1 4 0 R/F2 6 0 R>>>>/Contents 5 0 R>>endobj
4 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold>>endobj
5 0 obj<</Length 130>>stream
BT
0.29 0.56 0.85 rg
/F1 36 Tf
1 0 0 1 95 85 Tm
(CAYU) Tj
/F2 14 Tf
1 0 0 1 85 55 Tm
(Browser Automation) Tj
ET
endstream
endobj
6 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
xref
0 7
0000000000 65535 f
0000000009 00000 n
0000000052 00000 n
0000000101 00000 n
0000000247 00000 n
0000000316 00000 n
0000000497 00000 n
trailer<</Size 7/Root 1 0 R>>
startxref
560
%%EOF`
    )

    // Text file with clear test content
    const TEXT_TEST = new TextEncoder().encode(
      `=================================
        CAYU
=================================

This is a test file generated by
Cayu Browser Automation.

Timestamp: ${new Date().toISOString()}
Purpose: Upload testing

=================================
`
    )

    switch (mimeType) {
      case 'image/gif':
        return GIF_CHECKERBOARD.buffer
      case 'image/svg+xml':
        return SVG_TEST.buffer
      case 'application/pdf':
        return PDF_TEST.buffer
      case 'text/plain':
        return TEXT_TEST.buffer
      case 'text/csv':
        return new TextEncoder().encode('# CAYU Browser Automation - Test File\nid,name,status,description\n1,Test Item,active,Generated by CAYU\n2,Sample Data,pending,Browser Automation test\n').buffer
      case 'application/json':
        return new TextEncoder().encode(JSON.stringify({
          _generator: 'CAYU Browser Automation',
          _purpose: 'Upload testing',
          _timestamp: new Date().toISOString(),
          data: {
            id: 1,
            name: 'Test Item',
            status: 'active'
          }
        }, null, 2)).buffer
      default:
        // Default: small binary blob with marker for unknown types
        return new TextEncoder().encode('CAYU Browser Automation - Test File').buffer
    }
  }

  /**
   * Generate a test image using canvas (PNG, JPEG, or WebP)
   * Creates a high-resolution image with "CAYU" branding
   */
  private generateTestImage(mimeType: string): ArrayBuffer {
    const canvas = document.createElement('canvas')
    // High resolution for crisp text (3x scale)
    canvas.width = 600
    canvas.height = 300
    const ctx = canvas.getContext('2d')!

    // Blue gradient background
    const gradient = ctx.createLinearGradient(0, 0, 600, 300)
    gradient.addColorStop(0, '#4a90d9')
    gradient.addColorStop(1, '#357abd')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 600, 300)

    // White "CAYU" text
    ctx.fillStyle = 'white'
    ctx.font = 'bold 84px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('CAYU', 300, 120)

    // Smaller subtitle
    ctx.font = '36px Arial, sans-serif'
    ctx.fillText('Browser Automation', 300, 210)

    // Border
    ctx.strokeStyle = 'white'
    ctx.lineWidth = 6
    ctx.strokeRect(12, 12, 576, 276)

    // Convert to blob and then ArrayBuffer (high quality)
    const dataUrl = canvas.toDataURL(mimeType, 1.0)
    const base64 = dataUrl.split(',')[1]
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes.buffer
  }

  /**
   * Load html2canvas-pro from CDN (cached after first load)
   * Using CDN avoids requiring the package in starter-base's package.json
   */
  private async loadHtml2Canvas(): Promise<Html2CanvasFn> {
    const win = window as unknown as WindowWithHtml2Canvas

    // Return cached if already loaded
    if (win.html2canvas) {
      return win.html2canvas
    }

    return new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = HTML2CANVAS_CDN_URL

      // Timeout to prevent hanging if CDN is unreachable
      const timeout = setTimeout(() => {
        reject(new Error(`Timeout loading html2canvas from CDN after ${HTML2CANVAS_LOAD_TIMEOUT_MS}ms`))
      }, HTML2CANVAS_LOAD_TIMEOUT_MS)

      script.onload = () => {
        clearTimeout(timeout)
        const html2canvas = (window as unknown as WindowWithHtml2Canvas).html2canvas
        if (html2canvas) {
          resolve(html2canvas)
        } else {
          reject(new Error('html2canvas not found on window after script load'))
        }
      }

      script.onerror = () => {
        clearTimeout(timeout)
        reject(new Error('Failed to load html2canvas from CDN'))
      }

      document.head.appendChild(script)
    })
  }

  /**
   * Capture a screenshot using html2canvas-pro (loaded from CDN)
   * Dynamically scales to ensure output stays under Claude's 2000px limit for many-image requests
   */
  private async captureScreenshot(): Promise<string | undefined> {
    try {
      const html2canvas = await this.loadHtml2Canvas()

      // Claude API limit: 2000px max dimension for many-image requests
      // Use 1600px as safe buffer to account for any rounding
      const MAX_DIMENSION = 1600
      const bodyWidth = document.body.scrollWidth
      const bodyHeight = document.body.scrollHeight
      const maxSize = Math.max(bodyWidth, bodyHeight)

      // Calculate scale: use 0.5 as default, but reduce further if needed to fit within limit
      const scale = Math.min(0.5, MAX_DIMENSION / maxSize)

      const canvas = await html2canvas(document.body, {
        logging: false,
        useCORS: true,
        scale,
      })
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7)
      console.log('[BrowserUseAgent] Screenshot captured successfully', {
        width: canvas.width,
        height: canvas.height,
        scale: scale.toFixed(3),
        size: `${Math.round(dataUrl.length / 1024)}KB`,
      })
      return dataUrl
    } catch (error) {
      console.warn('[BrowserUseAgent] Screenshot failed:', error)
      return undefined
    }
  }

  /**
   * Get a human-readable description of an element
   */
  private getElementDescription(element: HTMLElement): string {
    const tag = element.tagName.toLowerCase()
    const id = element.id ? `#${element.id}` : ''
    const className = element.className && typeof element.className === 'string'
      ? `.${element.className.split(' ').filter(Boolean).join('.')}`
      : ''
    const text = element.textContent?.trim().slice(0, 30) || ''

    return `<${tag}${id}${className}>${text ? ` "${text}"` : ''}`.trim()
  }

  /**
   * Sleep for a given number of milliseconds
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  /**
   * Get all state-related attributes from an element (data-* and aria-*)
   */
  private getElementStateAttrs(element: HTMLElement): Record<string, string> {
    const attrs: Record<string, string> = {}

    for (const attr of element.attributes) {
      // Capture data-* attributes (except data-radix internal ones)
      if (attr.name.startsWith('data-') && !attr.name.startsWith('data-radix-')) {
        attrs[attr.name] = attr.value
      }
      // Capture aria-* attributes
      if (attr.name.startsWith('aria-')) {
        attrs[attr.name] = attr.value
      }
    }

    // Also check for standard state properties
    if ('checked' in element && typeof (element as HTMLInputElement).checked === 'boolean') {
      attrs['checked'] = String((element as HTMLInputElement).checked)
    }
    if ('selected' in element && typeof (element as HTMLOptionElement).selected === 'boolean') {
      attrs['selected'] = String((element as HTMLOptionElement).selected)
    }

    return attrs
  }

  /**
   * Find all open overlays (popovers, dialogs, menus, dropdowns)
   */
  private getOpenOverlays(): string[] {
    const overlays: string[] = []

    // Radix popovers/dialogs with data-state="open"
    document.querySelectorAll('[data-state="open"]').forEach(el => {
      const role = el.getAttribute('role')
      const tag = el.tagName.toLowerCase()
      if (role === 'dialog') {
        overlays.push('dialog (open)')
      } else if (role === 'menu' || role === 'listbox') {
        overlays.push(`${role} (open)`)
      } else if (el.hasAttribute('data-radix-popper-content-wrapper') || el.closest('[data-radix-popper-content-wrapper]')) {
        overlays.push('popover (open)')
      } else {
        // Generic open state
        const desc = role || tag
        if (!overlays.includes(`${desc} (open)`)) {
          overlays.push(`${desc} (open)`)
        }
      }
    })

    // Native dialogs
    document.querySelectorAll('dialog[open]').forEach(() => {
      if (!overlays.includes('dialog (open)')) {
        overlays.push('dialog (open)')
      }
    })

    // Visible modals (common patterns)
    document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"])').forEach(el => {
      const style = window.getComputedStyle(el)
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        if (!overlays.includes('dialog (open)')) {
          overlays.push('dialog (open)')
        }
      }
    })

    // Alertdialogs - distinguish between error dialogs and confirmation dialogs
    document.querySelectorAll('[role="alertdialog"]').forEach(el => {
      const style = window.getComputedStyle(el)
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        // Only our specific error dialog is labeled as an error
        const isErrorDialog = el.id === 'cayu-error-dialog'
        const label = isErrorDialog ? 'alertdialog (error)' : 'alertdialog (open)'
        if (!overlays.includes(label)) {
          overlays.push(label)
        }
      }
    })

    return overlays
  }

  /**
   * Get actual DOM elements of open overlays (for before/after comparison)
   */
  private getOpenOverlayElements(): Set<HTMLElement> {
    const overlays = new Set<HTMLElement>()

    // Radix popovers/dialogs with data-state="open"
    document.querySelectorAll<HTMLElement>('[data-state="open"]').forEach(el => {
      const role = el.getAttribute('role')
      // Only include actual content containers, not triggers
      if (role === 'dialog' || role === 'menu' || role === 'listbox' ||
          el.hasAttribute('data-radix-popper-content-wrapper')) {
        overlays.add(el)
      }
    })

    // Native dialogs
    document.querySelectorAll<HTMLElement>('dialog[open]').forEach(el => {
      overlays.add(el)
    })

    // Visible role="dialog" elements
    document.querySelectorAll<HTMLElement>('[role="dialog"]:not([aria-hidden="true"])').forEach(el => {
      const style = window.getComputedStyle(el)
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        overlays.add(el)
      }
    })

    return overlays
  }

  /**
   * Get selectors from newly opened overlays (elements that weren't open before)
   */
  private getNewOverlaySelectors(overlaysBefore: Set<HTMLElement>): string[] {
    const overlaysAfter = this.getOpenOverlayElements()
    const selectors: string[] = []

    // Find overlays that are new (not in overlaysBefore)
    for (const overlay of overlaysAfter) {
      if (!overlaysBefore.has(overlay)) {
        // This is a new overlay - get all data-cayu selectors within it
        // Also check for Radix portals that render content outside the overlay element
        const contentElement = this.findOverlayContent(overlay)
        if (contentElement) {
          // Deduplicate first to ensure unique selectors
          this.deduplicateSelectors()

          contentElement.querySelectorAll<HTMLElement>('[data-cayu]').forEach(el => {
            const cayuValue = el.getAttribute('data-cayu')
            if (cayuValue) {
              selectors.push(`[data-cayu="${cayuValue}"]`)
            }
          })
        }
      }
    }

    return selectors
  }

  /**
   * Find the actual content element for an overlay (handles Radix portals)
   */
  private findOverlayContent(overlay: HTMLElement): HTMLElement | null {
    // If this is a Radix popper wrapper, the content is inside
    if (overlay.hasAttribute('data-radix-popper-content-wrapper')) {
      return overlay
    }

    // If this has role="listbox" or "menu", it's the content itself
    const role = overlay.getAttribute('role')
    if (role === 'listbox' || role === 'menu' || role === 'dialog') {
      return overlay
    }

    // For Radix Select, the listbox might be rendered in a portal
    // Check for recently added listbox/menu elements in the DOM
    const listbox = document.querySelector<HTMLElement>('[role="listbox"][data-state="open"]')
    if (listbox) return listbox

    const menu = document.querySelector<HTMLElement>('[role="menu"][data-state="open"]')
    if (menu) return menu

    // Fallback to the overlay itself
    return overlay
  }

  /**
   * Capture current UI state (for reporting after actions)
   */
  private captureUIState(element?: HTMLElement): UIState {
    return {
      url: window.location.pathname + window.location.search,
      elementAttrs: element ? this.getElementStateAttrs(element) : undefined,
      openOverlays: this.getOpenOverlays(),
    }
  }

  /**
   * Deduplicate data-cayu selectors in the current DOM.
   * If duplicates exist (e.g., two "MenuItem:delete"), ALL elements in the group
   * get renamed with indices: "MenuItem:delete:0", "MenuItem:delete:1"
   *
   * Fast operation: ~3-5ms for typical page with 200 elements.
   * Safe to call multiple times - idempotent.
   */
  private deduplicateSelectors(): void {
    const allElements = Array.from(document.querySelectorAll('[data-cayu]'))
    const selectorGroups = new Map<string, HTMLElement[]>()

    // Group by base selector (strip existing index suffix if present)
    for (const el of allElements) {
      const selector = el.getAttribute('data-cayu')!
      // Strip existing index suffix to get base selector
      const baseSelector = selector.replace(/:\d+$/, '')
      if (!selectorGroups.has(baseSelector)) {
        selectorGroups.set(baseSelector, [])
      }
      selectorGroups.get(baseSelector)!.push(el as HTMLElement)
    }

    // Rename duplicates with indices
    for (const [baseSelector, elements] of selectorGroups) {
      if (elements.length > 1) {
        elements.forEach((el, index) => {
          el.setAttribute('data-cayu', `${baseSelector}:${index}`)
        })
      } else if (elements.length === 1) {
        // Single element - ensure it has the base selector (no index)
        elements[0].setAttribute('data-cayu', baseSelector)
      }
    }
  }

  /**
   * Get all elements with data-cayu attributes for reliable targeting.
   * Runs deduplication first to ensure unique selectors.
   */
  private getDataCayuElements(): string[] {
    // Deduplicate before returning list
    this.deduplicateSelectors()

    const elements: string[] = []
    document.querySelectorAll('[data-cayu]').forEach(el => {
      const cayuValue = el.getAttribute('data-cayu')
      if (cayuValue) {
        elements.push(`[data-cayu="${cayuValue}"]`)
      }
    })
    return elements.slice(0, 100) // Increased limit for better coverage
  }

  /**
   * Check for error boundary and return error message if present
   */
  private getErrorBoundaryMessage(): string | undefined {
    const errorBoundary = document.querySelector('[data-error-boundary="true"]')
    if (errorBoundary) {
      return errorBoundary.getAttribute('data-error-message') || 'Unknown error'
    }
    return undefined
  }

  /**
   * Get form validation errors from the page
   * Detects shadcn/ui FormMessage components and aria-invalid inputs
   */
  private getFormValidationErrors(): { field: string; message: string }[] {
    const errors: { field: string; message: string }[] = []

    // Find inputs with aria-invalid="true"
    document.querySelectorAll<HTMLElement>('[aria-invalid="true"]').forEach(input => {
      // Get field name from data-cayu, name, id, or placeholder
      const cayuAttr = input.getAttribute('data-cayu')
      const fieldName = cayuAttr?.split(':')[1]
        || input.getAttribute('name')
        || input.getAttribute('id')
        || input.getAttribute('placeholder')
        || 'unknown'

      // Find associated error message via aria-describedby
      const describedBy = input.getAttribute('aria-describedby')
      if (describedBy) {
        // aria-describedby can have multiple space-separated IDs
        const ids = describedBy.split(' ')
        for (const id of ids) {
          const errorEl = document.getElementById(id)
          if (errorEl?.textContent?.trim()) {
            errors.push({ field: fieldName, message: errorEl.textContent.trim() })
            return
          }
        }
      }

      // Fallback: look for sibling/nearby text-destructive element
      const container = input.closest('[data-slot="form-item"]') || input.parentElement
      const errorMessage = container?.querySelector('.text-destructive')?.textContent?.trim()
      if (errorMessage) {
        errors.push({ field: fieldName, message: errorMessage })
      }
    })

    // Also scan for text-destructive elements directly (in case aria-invalid not set)
    document.querySelectorAll<HTMLElement>('.text-destructive').forEach(errorEl => {
      const message = errorEl.textContent?.trim()
      if (!message) return

      // Skip if already captured via aria-invalid
      if (errors.some(e => e.message === message)) return

      // Try to find associated field name from nearby input/label
      const formItem = errorEl.closest('[data-slot="form-item"]') || errorEl.parentElement
      const input = formItem?.querySelector('input, select, textarea')
      const label = formItem?.querySelector('label')

      const fieldName = input?.getAttribute('name')
        || input?.getAttribute('id')
        || label?.textContent?.replace('*', '').trim()
        || 'form'

      errors.push({ field: fieldName, message })
    })

    return errors
  }

  /**
   * Cleanup resources
   */
  destroy(): void {
    if (this.cleanupFn) {
      this.cleanupFn()
    }
  }
}
