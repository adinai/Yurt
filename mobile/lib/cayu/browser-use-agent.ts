/**
 * Browser Use Agent (Mobile/Expo Web)
 *
 * Executes browser commands received from the Cayu platform (via postMessage).
 * Simplified version of the web SDK's browser-use-agent, adapted for React Native Web.
 *
 * Supported commands:
 * - screenshot: Capture page screenshot using html2canvas
 * - navigate: Navigate using Expo Router
 * - click: Tap simulation for RN Web components
 * - type: Text input
 * - clear: Clear input field
 * - waitFor: Wait for element to appear
 * - reload: Refresh the page
 * - getPageInfo: Get current page state
 */

import {
  isInsideIframe,
  sendToParent,
  listenFromParentMultiple,
  CayuMessageTypes,
} from './parent-messaging'

// =============================================================================
// TYPES
// =============================================================================

export interface BrowserCommand {
  action: 'click' | 'type' | 'waitFor' | 'navigate' | 'screenshot' | 'getValue' | 'isVisible' | 'clear' | 'getPageInfo' | 'reload'
  selector?: string
  text?: string
  path?: string
  timeout?: number
  continueOnError?: boolean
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
  uiState?: UIState
  /** Form validation errors (from aria-invalid inputs) */
  validationErrors?: { field: string; message: string }[]
  /** Selectors available in newly opened overlays (dropdowns, dialogs, menus) */
  newOverlaySelectors?: string[]
}

export interface UIState {
  url: string
  title?: string
  openOverlays: string[]
}

export interface StoredError {
  message: string
  stack?: string
  timestamp: number
  type: string
}

export interface NetworkError {
  url: string
  status: number
  body: string
  method: string
}

export interface ExpoError {
  type: string
  file: string
  line?: number
  column?: number
  message: string
}

// Type for modern-screenshot loaded from CDN
interface ModernScreenshot {
  domToPng: (node: Node, options?: object) => Promise<string>
  domToJpeg: (node: Node, options?: object) => Promise<string>
}

interface WindowWithModernScreenshot extends Window {
  modernScreenshot?: ModernScreenshot
}

// =============================================================================
// CONSTANTS
// =============================================================================

const MODERN_SCREENSHOT_CDN_URL = 'https://unpkg.com/modern-screenshot@4.6.8/dist/index.js'
const SCREENSHOT_LOAD_TIMEOUT_MS = 10000

// =============================================================================
// BROWSER USE AGENT
// =============================================================================

export class BrowserUseAgent {
  private isExecuting = false
  private currentSessionId: string | null = null
  private cancelled = false
  private cleanupFn: (() => void) | null = null
  private highlightCleanups: Map<HTMLElement, () => void> = new Map()
  private headless = false

  // Error capture (matches web agent)
  private errorStore: StoredError[] = []
  private networkErrors: NetworkError[] = []
  private expoErrors: ExpoError[] = []

  constructor() {
    const isHeadless = (window as any).__CAYU_HEADLESS === true

    if (!isHeadless && !isInsideIframe()) {
      console.log('[MobileBrowserUseAgent] Not in iframe or headless, skipping initialization')
      return
    }

    this.headless = isHeadless

    if (!isHeadless) {
      this.setupMessageListener()
    }
    this.setupErrorListener()
    this.interceptNetworkErrors()
    this.interceptConsoleErrors()

    if (isHeadless) {
      // Expose instance for Playwright to call via page.evaluate()
      ;(window as any).__cayuBrowserAgent = this
    }

    console.log(`[MobileBrowserUseAgent] Initialized (${isHeadless ? 'headless' : 'iframe'})`)
  }

  /**
   * Public API for headless mode (Playwright).
   * Executes commands and returns results directly instead of via postMessage.
   */
  async runCommands(commands: BrowserCommand[], includeScreenshot?: boolean): Promise<{
    results: CommandResult[]
    errors: { frontend?: StoredError[]; network: NetworkError[]; expo: ExpoError[] }
    screenshot?: string
  }> {
    if (this.isExecuting) {
      return { results: [{ step: 0, action: 'error', success: false, error: 'Already executing' }], errors: { network: [], expo: [] } }
    }

    this.isExecuting = true
    this.currentSessionId = `headless-${Date.now()}`
    this.cancelled = false
    this.networkErrors = []
    this.expoErrors = []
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
      try { screenshot = await this.captureScreenshot() } catch { /* skip */ }
    }

    this.isExecuting = false

    return {
      results,
      errors: {
        frontend: this.errorStore.length > 0 ? this.errorStore : undefined,
        network: this.networkErrors,
        expo: this.expoErrors,
      },
      screenshot,
    }
  }

  private setupMessageListener(): void {
    this.cleanupFn = listenFromParentMultiple({
      [CayuMessageTypes.BROWSER_COMMAND]: (data: unknown) => {
        const { sessionId, commands, includeScreenshot } = data as {
          sessionId: string
          commands: BrowserCommand[]
          includeScreenshot?: boolean
        }
        this.executeCommands(sessionId, commands, includeScreenshot)
      },
      [CayuMessageTypes.BROWSER_CANCEL]: (data: unknown) => {
        const { sessionId } = data as { sessionId: string }
        if (this.currentSessionId === sessionId) {
          console.log('[MobileBrowserUseAgent] Cancelling session:', sessionId)
          this.cancelled = true
          this.clearAllHighlights()
        }
      },
      [CayuMessageTypes.BROWSER_PING]: async () => {
        // PING checks CURRENT state only, not stored history
        // Stored errors are returned with command results, not via PING
        // This prevents stale errors from blocking after a fix is applied

        // Check for error boundary
        const errorBoundaryMessage = this.getErrorBoundaryMessage()
        if (errorBoundaryMessage) {
          console.log('[MobileBrowserUseAgent] Ping: error boundary detected')
          sendToParent(CayuMessageTypes.BROWSER_PONG, {
            timestamp: Date.now(),
            healthy: false,
            error: errorBoundaryMessage,
            errorType: 'ERROR_BOUNDARY'
          })
          return
        }

        // Check if app content exists (blank page detection)
        // Wait briefly for React to mount (Metro bundled but React may not have rendered yet)
        let appContent = document.querySelector('#root, [data-testid="app-root"], main')
        let hasContent = !!(appContent && appContent.children.length > 0)

        // If no content, wait up to 2 seconds for initial render
        if (!hasContent) {
          for (let i = 0; i < 4; i++) {
            await new Promise(resolve => setTimeout(resolve, 500))
            appContent = document.querySelector('#root, [data-testid="app-root"], main')
            hasContent = !!(appContent && appContent.children.length > 0)
            if (hasContent) break
          }
        }

        console.log('[MobileBrowserUseAgent] Received ping, sending pong. Healthy:', hasContent)
        sendToParent(CayuMessageTypes.BROWSER_PONG, {
          timestamp: Date.now(),
          healthy: hasContent,
          error: hasContent ? null : 'PAGE_BLANK',
          errorType: hasContent ? null : 'BLANK_PAGE'
        })
      },
    })
  }

  private async executeCommands(
    sessionId: string,
    commands: BrowserCommand[],
    includeScreenshot?: boolean
  ): Promise<void> {
    if (this.isExecuting) {
      console.warn('[MobileBrowserUseAgent] Already executing commands, ignoring new request')
      return
    }

    this.isExecuting = true
    this.currentSessionId = sessionId
    this.cancelled = false

    // Clear all errors from previous execution
    this.errorStore = []
    this.networkErrors = []
    this.expoErrors = []

    const results: CommandResult[] = []
    let hasError = false

    for (let i = 0; i < commands.length; i++) {
      if (this.cancelled) {
        console.log('[MobileBrowserUseAgent] Execution cancelled')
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

      if (!result.success && !command.continueOnError) {
        hasError = true
        break
      }
    }

    // Capture screenshot if requested and no error (or forced)
    let screenshot: string | undefined
    if (includeScreenshot && !hasError) {
      screenshot = await this.captureScreenshot()
    }

    // Clean up highlights
    this.clearAllHighlights()

    // Send results back with captured errors
    sendToParent(CayuMessageTypes.BROWSER_RESULTS, {
      sessionId,
      results,
      errors: {
        frontend: this.errorStore.length > 0 ? this.errorStore : undefined,
        network: this.networkErrors,
        expo: this.expoErrors,
        hint: this.networkErrors.length > 0 || this.expoErrors.length > 0
          ? 'Check backend logs for more details'
          : undefined,
      },
      screenshot,
    })

    this.isExecuting = false
    this.currentSessionId = null
  }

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
        case 'waitFor':
          result = await this.waitFor(command.selector!, timeout, step)
          break
        case 'navigate':
          result = await this.navigate(command.path!, step)
          break
        case 'getValue':
          result = await this.getValue(command.selector!, step)
          break
        case 'isVisible':
          result = await this.isVisible(command.selector!, step)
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
            // Include data-cayu selectors for reliable element targeting (like web agent)
            elements: this.getDataCayuElements(),
            // Check for error boundaries
            error: this.getErrorBoundaryMessage(),
            // Check for form validation errors
            validationErrors: this.getFormValidationErrors(),
          }
          break
        case 'reload':
          // Soft reload - re-fetches data without full page refresh
          try {
            const queryClient = (window as any).__cayuQueryClient

            let reloaded = false

            // Primary: Invalidate TanStack Query cache (triggers refetch for active queries)
            if (queryClient?.invalidateQueries) {
              await queryClient.invalidateQueries()
              reloaded = true
              console.log('[MobileBrowserUseAgent] Soft reload: invalidated TanStack Query cache')
            }

            // Fallback: Hard reload if queryClient not available
            if (!reloaded) {
              console.log('[MobileBrowserUseAgent] Soft reload: falling back to hard reload')
              window.location.reload()
            }

            await this.sleep(300) // Wait for data to refetch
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
        default:
          result = {
            step,
            action: command.action,
            success: false,
            error: `Unknown action: ${command.action}`,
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

  // =============================================================================
  // ELEMENT FINDING
  // =============================================================================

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

  private findElement(selector: string): HTMLElement | null {
    // Deduplicate data-cayu selectors before searching
    // This ensures unique selectors even after navigation mid-command-batch
    if (selector.startsWith('[data-cayu=')) {
      this.deduplicateSelectors()
    }

    // Try selector variants (handles underscore vs hyphen mismatch)
    const selectorVariants = this.normalizeSelector(selector)

    // Try standard CSS selector first (with underscore/hyphen variants)
    // For data-cayu selectors, find the first VISIBLE element (skip hidden React Navigation screens)
    for (const selectorVariant of selectorVariants) {
      try {
        if (selectorVariant.startsWith('[data-cayu=')) {
          const elements = document.querySelectorAll<HTMLElement>(selectorVariant)
          for (const el of elements) {
            if (this.isElementVisible(el)) {
              if (selectorVariant !== selector) {
                console.log(`[MobileBrowserUseAgent] Found element using normalized selector: ${selectorVariant}`)
              }
              return el
            }
          }
        } else {
          const element = document.querySelector<HTMLElement>(selectorVariant)
          if (element) {
            if (selectorVariant !== selector) {
              console.log(`[MobileBrowserUseAgent] Found element using normalized selector: ${selectorVariant}`)
            }
            return element
          }
        }
      } catch {
        // Invalid CSS selector, try next variant or fallbacks
      }
    }

    // Smart fallback for data-cayu selectors that weren't found
    const cayuMatch = selector.match(/\[data-cayu=['"]?([^'":\]]+):([^'":\]]+)['"]?\]/)
    if (cayuMatch) {
      const [, componentType, context] = cayuMatch
      const contextLower = context.toLowerCase().replace(/-/g, ' ')
      // Extract keywords for fuzzy matching (e.g., "select-status" → ["select", "status"])
      const contextKeywords = contextLower.split(' ').filter(k => k.length > 2)

      // Button/Pressable: look for element with matching text content
      if (componentType === 'Button' || componentType === 'Pressable') {
        const elements = document.querySelectorAll<HTMLElement>('[role="button"], button')
        for (const el of elements) {
          if (el.textContent?.toLowerCase().includes(contextLower)) {
            console.log(`[MobileBrowserUseAgent] ${componentType} fallback: found by text "${context}"`)
            return el
          }
        }
      }

      // Input/TextInput: look for input with matching placeholder or name
      if (componentType === 'Input' || componentType === 'TextInput' || componentType === 'Textarea') {
        const inputs = document.querySelectorAll<HTMLElement>('input, textarea')
        for (const el of inputs) {
          const placeholder = el.getAttribute('placeholder')?.toLowerCase() || ''
          const name = el.getAttribute('name')?.toLowerCase() || ''
          if (placeholder.includes(contextLower) || name.includes(contextLower)) {
            console.log(`[MobileBrowserUseAgent] ${componentType} fallback: found by placeholder/name "${context}"`)
            return el
          }
        }
      }
    }

    // Handle :contains() and :has-text() pseudo-selectors (jQuery/Playwright style, not native CSS)
    // Pattern: selector:contains('text') or selector:has-text('text')
    const containsMatch = selector.match(/^(.+?):(contains|has-text)\(['"](.+?)['"]\)$/)
    if (containsMatch) {
      const [, baseSelector, , searchText] = containsMatch
      try {
        const candidates = document.querySelectorAll<HTMLElement>(baseSelector)
        // First pass: prefer EXACT text match (avoids "Create" matching "Create Task")
        for (const el of candidates) {
          if (el.textContent?.trim() === searchText) {
            console.log(`[MobileBrowserUseAgent] Found element with EXACT text '${searchText}'`)
            return el
          }
        }
        // Second pass: fall back to contains match
        for (const el of candidates) {
          if (el.textContent?.includes(searchText)) {
            console.log(`[MobileBrowserUseAgent] Found element containing text '${searchText}'`)
            return el
          }
        }
      } catch {
        // Invalid base selector, fall through
      }
      // No match found, fall through to other methods
    }

    // Parse various role/text formats that Claude might use:
    // - role: "text" (e.g., 'button: "Create Task"' from getPageInfo)
    // - role: 'text' (single quotes)
    const roleTextPatterns = [
      /^(\w+):\s*"(.+)"$/,                    // button: "Create Task"
      /^(\w+):\s*'(.+)'$/,                    // button: 'Create Task'
    ]

    for (const pattern of roleTextPatterns) {
      const match = selector.match(pattern)
      if (match) {
        const [, role, text] = match
        const textLower = text.toLowerCase()
        const roleLower = role.toLowerCase()
        console.log(`[MobileBrowserUseAgent] Parsed selector: role="${role}", text="${text}"`)

        // Build appropriate selector based on role
        let roleSelector: string
        if (roleLower === 'button') {
          roleSelector = '[role="button"], button'
        } else if (roleLower === 'link') {
          roleSelector = '[role="link"], a'
        } else if (roleLower === 'tab') {
          roleSelector = '[role="tab"], [role="button"]' // Expo tabs often use role="button"
        } else if (roleLower === 'text') {
          // text=Something syntax - search all interactive elements
          roleSelector = '[role="button"], [role="link"], [role="tab"], button, a, [tabindex="0"]'
        } else {
          roleSelector = `[role="${roleLower}"]`
        }

        const elements = document.querySelectorAll<HTMLElement>(roleSelector)
        console.log(`[MobileBrowserUseAgent] Found ${elements.length} elements matching "${roleSelector}"`)

        // First pass: look for EXACT text match (more reliable)
        for (const el of Array.from(elements)) {
          const elText = el.textContent?.trim()
          if (elText?.toLowerCase() === textLower) {
            console.log(`[MobileBrowserUseAgent] Found element by EXACT text: "${elText}"`)
            return el
          }
        }

        // Second pass: look for partial text match (fallback)
        for (const el of Array.from(elements)) {
          const elText = el.textContent?.trim().slice(0, 50)
          if (el.textContent?.toLowerCase().includes(textLower)) {
            console.log(`[MobileBrowserUseAgent] Found element by partial text: "${elText}"`)
            return el
          }
          // Also check aria-label (common for icon tabs)
          const ariaLabel = el.getAttribute('aria-label')?.toLowerCase()
          if (ariaLabel && ariaLabel.includes(textLower)) {
            console.log(`[MobileBrowserUseAgent] Found element by aria-label: "${ariaLabel}"`)
            return el
          }
        }
        console.log(`[MobileBrowserUseAgent] No element found containing text "${text}"`)
        // List first 5 elements for debugging
        Array.from(elements).slice(0, 5).forEach((el, i) => {
          console.log(`[MobileBrowserUseAgent]   Element ${i}: "${el.textContent?.trim().slice(0, 30)}"`)
        })
        // If we matched a pattern but found no element, don't try other patterns
        break
      }
    }

    // Handle text/Something syntax (Cayu-style, e.g., "text/Create New Task")
    const textSlashMatch = selector.match(/^text\/(.+)$/i)
    if (textSlashMatch) {
      const searchText = textSlashMatch[1].toLowerCase()
      const interactiveElements = document.querySelectorAll<HTMLElement>(
        '[role="button"], [role="link"], [role="tab"], button, a, [tabindex="0"], [data-cayu]'
      )
      for (const el of Array.from(interactiveElements)) {
        if (el.textContent?.toLowerCase().includes(searchText)) {
          console.log(`[MobileBrowserUseAgent] Found element with text/'${searchText}'`)
          return el
        }
      }
    }

    // Handle text=Something syntax (Playwright-style)
    const textMatch = selector.match(/^text=(.+)$/i)
    if (textMatch) {
      const textLower = textMatch[1].toLowerCase()
      const interactiveElements = document.querySelectorAll<HTMLElement>(
        '[role="button"], [role="link"], [role="tab"], button, a, [tabindex="0"]'
      )
      for (const el of Array.from(interactiveElements)) {
        if (el.textContent?.toLowerCase().includes(textLower)) {
          return el
        }
      }
    }

    // Fallback: find by text content in interactive elements
    // React Native Web renders Pressable/TouchableOpacity as divs with role="button"
    const textLower = selector.toLowerCase()
    const interactiveElements = document.querySelectorAll<HTMLElement>(
      '[role="button"], [role="link"], button, a, [tabindex="0"], [data-testid]'
    )

    for (const el of Array.from(interactiveElements)) {
      if (el.textContent?.toLowerCase().includes(textLower)) {
        return el
      }
      // Also check aria-label for icon buttons
      const ariaLabel = el.getAttribute('aria-label')?.toLowerCase()
      if (ariaLabel && ariaLabel.includes(textLower)) {
        return el
      }
    }

    return null
  }

  // =============================================================================
  // COMMANDS
  // =============================================================================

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

    // Scroll into view
    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    await this.sleep(400)

    // React Native Web uses Pressable which listens to pointer events
    // Simulate full click sequence for compatibility
    element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    await this.sleep(50)
    element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }))
    element.click()

    // Wait for UI to stabilize (dropdowns, modals, dialogs)
    await this.sleep(300)
    cleanup()

    // Check for new overlays and get their selectors
    const newOverlaySelectors = this.getNewOverlaySelectors(overlaysBefore)

    const result: CommandResult = {
      step,
      action: 'click',
      success: true,
      element: this.getElementDescription(element),
      uiState: {
        url: window.location.pathname + window.location.search,
        title: document.title,
        openOverlays: this.getOpenOverlays(),
      },
    }

    // Only include newOverlaySelectors if there are any
    if (newOverlaySelectors.length > 0) {
      result.newOverlaySelectors = newOverlaySelectors
    }

    return result
  }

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
    element.focus()
    await this.sleep(50)

    // Get native value setter for React change detection
    const isTextArea = element instanceof HTMLTextAreaElement
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      isTextArea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
      'value'
    )?.set

    // Type character by character
    let currentValue = ''
    for (const char of text) {
      if (this.cancelled) break
      currentValue += char

      if (nativeInputValueSetter) {
        nativeInputValueSetter.call(element, currentValue)
      } else {
        element.value = currentValue
      }

      element.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: char,
      }))

      await this.sleep(30)
    }

    element.dispatchEvent(new Event('change', { bubbles: true }))
    await this.sleep(100)
    cleanup()

    // Verify the value was actually set
    const actualValue = element.value
    if (actualValue !== text) {
      return {
        step,
        action: 'type',
        success: false,
        error: `Type verification failed: expected "${text}" but input contains "${actualValue}"`,
        element: this.getElementDescription(element),
      }
    }

    return {
      step,
      action: 'type',
      success: true,
      element: this.getElementDescription(element),
      value: text,
    }
  }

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

    const isTextArea = element instanceof HTMLTextAreaElement
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      isTextArea ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
      'value'
    )?.set

    if (nativeInputValueSetter) {
      nativeInputValueSetter.call(element, '')
    } else {
      element.value = ''
    }

    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
    element.dispatchEvent(new Event('change', { bubbles: true }))

    // Verify the value was actually cleared
    const actualValue = element.value
    if (actualValue !== '') {
      return {
        step,
        action: 'clear',
        success: false,
        error: `Clear verification failed: input still contains "${actualValue}"`,
        element: this.getElementDescription(element),
      }
    }

    return {
      step,
      action: 'clear',
      success: true,
      element: this.getElementDescription(element),
    }
  }

  private async waitFor(selector: string, timeout: number, step: number): Promise<CommandResult> {
    const startTime = Date.now()

    while (Date.now() - startTime < timeout) {
      if (this.cancelled) break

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

  private async navigate(path: string, step: number): Promise<CommandResult> {
    try {
      // Strip origin if it matches current page (avoid full reload, use SPA navigation)
      if (path.startsWith('http')) {
        try {
          const url = new URL(path)
          if (url.origin === window.location.origin) {
            path = url.pathname + url.search + url.hash
          }
        } catch { /* not a valid URL, use as-is */ }
      }

      // Try Expo Router navigation
      const router = (window as any).expoRouter
      if (router?.push) {
        router.push(path)
        await this.sleep(500)
        return {
          step,
          action: 'navigate',
          success: true,
          value: path,
        }
      }

      // Fallback to window.location
      window.location.href = path
      await this.sleep(500)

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
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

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

    // Get value from input/textarea, or textContent from other elements
    const inputElement = element as HTMLInputElement | HTMLTextAreaElement
    const value = 'value' in element ? inputElement.value : element.textContent || ''

    return {
      step,
      action: 'getValue',
      success: true,
      value,
    }
  }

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

    const style = window.getComputedStyle(element)
    const visible = style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'

    return {
      step,
      action: 'isVisible',
      success: true,
      visible,
    }
  }

  // =============================================================================
  // SCREENSHOT
  // =============================================================================

  private async loadModernScreenshot(): Promise<ModernScreenshot> {
    const win = window as unknown as WindowWithModernScreenshot

    if (win.modernScreenshot) {
      return win.modernScreenshot
    }

    return new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = MODERN_SCREENSHOT_CDN_URL

      const timeout = setTimeout(() => {
        reject(new Error(`Timeout loading modern-screenshot from CDN after ${SCREENSHOT_LOAD_TIMEOUT_MS}ms`))
      }, SCREENSHOT_LOAD_TIMEOUT_MS)

      script.onload = () => {
        clearTimeout(timeout)
        const modernScreenshot = (window as unknown as WindowWithModernScreenshot).modernScreenshot
        if (modernScreenshot) {
          resolve(modernScreenshot)
        } else {
          reject(new Error('modern-screenshot not found on window after script load'))
        }
      }

      script.onerror = () => {
        clearTimeout(timeout)
        reject(new Error('Failed to load modern-screenshot from CDN'))
      }

      document.head.appendChild(script)
    })
  }

  private async captureScreenshot(): Promise<string | undefined> {
    try {
      const modernScreenshot = await this.loadModernScreenshot()

      // Claude API limit: 2000px max dimension
      const MAX_DIMENSION = 1600
      const bodyWidth = document.body.scrollWidth
      const bodyHeight = document.body.scrollHeight
      const maxSize = Math.max(bodyWidth, bodyHeight)
      const scale = Math.min(0.5, MAX_DIMENSION / maxSize)

      // modern-screenshot returns data URL directly
      const dataUrl = await modernScreenshot.domToJpeg(document.body, {
        scale,
        quality: 0.7,
      })

      console.log('[MobileBrowserUseAgent] Screenshot captured successfully', {
        scale: scale.toFixed(3),
        size: `${Math.round(dataUrl.length / 1024)}KB`,
      })
      return dataUrl
    } catch (error) {
      console.warn('[MobileBrowserUseAgent] Screenshot failed:', error)
      return undefined
    }
  }

  // =============================================================================
  // HELPERS
  // =============================================================================

  private highlightElement(element: HTMLElement): () => void {
    if (!document.getElementById('cayu-mobile-highlight-styles')) {
      const style = document.createElement('style')
      style.id = 'cayu-mobile-highlight-styles'
      style.textContent = `
        @keyframes cayu-mobile-pulse {
          0%, 100% {
            box-shadow: 0 0 5px #0ff, 0 0 10px #0ff, 0 0 20px #0ff;
          }
          50% {
            box-shadow: 0 0 10px #0ff, 0 0 20px #0ff, 0 0 40px #0ff;
          }
        }
      `
      document.head.appendChild(style)
    }

    const originalStyles = {
      outline: element.style.outline,
      outlineOffset: element.style.outlineOffset,
      boxShadow: element.style.boxShadow,
      animation: element.style.animation,
    }

    element.style.outline = '2px solid #0ff'
    element.style.outlineOffset = '3px'
    element.style.boxShadow = '0 0 5px #0ff, 0 0 10px #0ff, 0 0 20px #0ff'
    element.style.animation = 'cayu-mobile-pulse 0.8s ease-in-out infinite'

    const cleanup = () => {
      element.style.outline = originalStyles.outline
      element.style.outlineOffset = originalStyles.outlineOffset
      element.style.boxShadow = originalStyles.boxShadow
      element.style.animation = originalStyles.animation
      this.highlightCleanups.delete(element)
    }

    this.highlightCleanups.set(element, cleanup)
    return cleanup
  }

  private clearAllHighlights(): void {
    for (const cleanup of Array.from(this.highlightCleanups.values())) {
      cleanup()
    }
    this.highlightCleanups.clear()
  }

  private getElementDescription(element: HTMLElement): string {
    const tag = element.tagName.toLowerCase()
    const id = element.id ? `#${element.id}` : ''
    const testId = element.getAttribute('data-testid') ? `[data-testid="${element.getAttribute('data-testid')}"]` : ''
    const text = element.textContent?.trim().slice(0, 30) || ''

    return `<${tag}${id}${testId}>${text ? ` "${text}"` : ''}`.trim()
  }

  private getOpenOverlays(): string[] {
    const overlays: string[] = []

    // React Native Web modals typically use role="dialog"
    document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"])').forEach(el => {
      const style = window.getComputedStyle(el)
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        overlays.push('dialog (open)')
      }
    })

    // Check for data-state="open" (Radix-based RN primitives)
    document.querySelectorAll('[data-state="open"]').forEach(el => {
      const role = el.getAttribute('role')
      if (role === 'dialog' && !overlays.includes('dialog (open)')) {
        overlays.push('dialog (open)')
      } else if (role === 'listbox' || role === 'menu') {
        if (!overlays.includes(`${role} (open)`)) {
          overlays.push(`${role} (open)`)
        }
      }
    })

    // Check for RN modal-like elements
    document.querySelectorAll('[data-testid*="modal"], [data-testid*="sheet"]').forEach(el => {
      const style = window.getComputedStyle(el)
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        const testId = el.getAttribute('data-testid') || 'modal'
        if (!overlays.includes(`${testId} (open)`)) {
          overlays.push(`${testId} (open)`)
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

    // Radix/RN primitives with data-state="open"
    document.querySelectorAll<HTMLElement>('[data-state="open"]').forEach(el => {
      const role = el.getAttribute('role')
      // Only include actual content containers, not triggers
      if (role === 'dialog' || role === 'menu' || role === 'listbox') {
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
        // Deduplicate first to ensure unique selectors
        this.deduplicateSelectors()

        overlay.querySelectorAll<HTMLElement>('[data-cayu]').forEach(el => {
          const cayuValue = el.getAttribute('data-cayu')
          if (cayuValue) {
            selectors.push(`[data-cayu="${cayuValue}"]`)
          }
        })

        // Also check for listbox/menu rendered in portals
        const listbox = document.querySelector<HTMLElement>('[role="listbox"][data-state="open"]')
        if (listbox && !overlaysBefore.has(listbox)) {
          listbox.querySelectorAll<HTMLElement>('[data-cayu]').forEach(el => {
            const cayuValue = el.getAttribute('data-cayu')
            if (cayuValue && !selectors.includes(`[data-cayu="${cayuValue}"]`)) {
              selectors.push(`[data-cayu="${cayuValue}"]`)
            }
          })
        }
      }
    }

    return selectors
  }

  /**
   * Check if an element is visible (not hidden by React Navigation or display:none)
   */
  private isElementVisible(el: HTMLElement): boolean {
    // Check ancestors for hidden screens (React Navigation pattern)
    // Only check display:none and visibility:hidden - aria-hidden is not reliable
    // as it may be set for accessibility reasons on visible elements
    let current: HTMLElement | null = el
    while (current) {
      const style = getComputedStyle(current)
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false
      }
      current = current.parentElement
    }
    return true
  }

  /**
   * Deduplicate data-cayu selectors in the current DOM.
   * If duplicates exist (e.g., two "Button:delete"), ALL elements in the group
   * get renamed with indices: "Button:delete:0", "Button:delete:1"
   *
   * Only considers VISIBLE elements - hidden screens from React Navigation
   * (display:none, visibility:hidden) are ignored to avoid false duplicates
   * from mounted-but-hidden navigation screens.
   */
  private deduplicateSelectors(): void {
    const allElements = Array.from(document.querySelectorAll('[data-cayu]'))
    const selectorGroups = new Map<string, HTMLElement[]>()

    // Group VISIBLE elements by base selector (strip existing index suffix if present)
    // Hidden elements (from React Navigation mounted-but-hidden screens) are ignored
    for (const el of allElements) {
      const htmlEl = el as HTMLElement
      const selector = el.getAttribute('data-cayu')!
      // Strip existing index suffix to get base selector
      const baseSelector = selector.replace(/:\d+$/, '')

      // Only group visible elements for deduplication
      if (this.isElementVisible(htmlEl)) {
        if (!selectorGroups.has(baseSelector)) {
          selectorGroups.set(baseSelector, [])
        }
        selectorGroups.get(baseSelector)!.push(htmlEl)
      } else {
        // Hidden elements get their base selector (remove any index suffix)
        // They won't be interacted with, so no need to index them
        htmlEl.setAttribute('data-cayu', baseSelector)
      }
    }

    // Rename visible duplicates with indices
    for (const [baseSelector, elements] of selectorGroups) {
      if (elements.length > 1) {
        elements.forEach((el, index) => {
          el.setAttribute('data-cayu', `${baseSelector}:${index}`)
        })
      } else if (elements.length === 1) {
        // Single visible element - ensure it has the base selector (no index)
        elements[0].setAttribute('data-cayu', baseSelector)
      }
    }
  }

  /**
   * Get all VISIBLE elements with data-cayu attributes for reliable targeting.
   * Runs deduplication first to ensure unique selectors.
   * Hidden elements from React Navigation mounted-but-hidden screens are excluded.
   */
  private getDataCayuElements(): string[] {
    // Deduplicate before returning list
    this.deduplicateSelectors()

    const elements: string[] = []
    document.querySelectorAll('[data-cayu]').forEach(el => {
      const htmlEl = el as HTMLElement
      const cayuValue = el.getAttribute('data-cayu')
      // Only include visible elements
      if (cayuValue && this.isElementVisible(htmlEl)) {
        elements.push(`[data-cayu="${cayuValue}"]`)
      }
    })
    return elements.slice(0, 100) // Limit for better coverage
  }

  /**
   * Get form validation errors from the page
   * Detects aria-invalid inputs and associated error messages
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
        const ids = describedBy.split(' ')
        for (const id of ids) {
          const errorEl = document.getElementById(id)
          if (errorEl?.textContent?.trim()) {
            errors.push({ field: fieldName, message: errorEl.textContent.trim() })
            return
          }
        }
      }

      // Fallback: look for sibling error element
      const container = input.parentElement
      const errorMessage = container?.querySelector('.text-destructive')?.textContent?.trim()
      if (errorMessage) {
        errors.push({ field: fieldName, message: errorMessage })
      }
    })

    return errors
  }

  private getInteractiveElements(): string[] {
    const elements: string[] = []

    // Get elements that are likely interactive (including tabs for Expo Router)
    document.querySelectorAll<HTMLElement>(
      '[role="button"], [role="link"], [role="tab"], button, a, input, textarea, [tabindex="0"], [data-testid]'
    ).forEach(el => {
      const testId = el.getAttribute('data-testid')
      const ariaLabel = el.getAttribute('aria-label')
      const text = el.textContent?.trim().slice(0, 30)

      if (testId) {
        elements.push(`[data-testid="${testId}"]`)
      } else if (ariaLabel) {
        elements.push(`[aria-label="${ariaLabel}"]`)
      } else if (text) {
        const role = el.getAttribute('role') || el.tagName.toLowerCase()
        elements.push(`${role}: "${text}"`)
      }
    })

    return elements.slice(0, 50) // Limit to 50 elements
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  // =============================================================================
  // ERROR CAPTURE
  // =============================================================================

  /**
   * Listen for frontend-error events (from error telemetry)
   */
  private setupErrorListener(): void {
    console.log('[MobileBrowserUseAgent] Setting up error listener')
    window.addEventListener('frontend-error', ((event: CustomEvent) => {
      const detail = event.detail
      const message = detail.message || 'Unknown error'

      console.log('[MobileBrowserUseAgent] Received frontend-error event:', detail)
      this.addErrorToStore({
        message,
        stack: detail.stack,
        timestamp: Date.now(),
        type: detail.type || 'unknown'
      })
    }) as EventListener)
  }

  /**
   * Add error to store with deduplication
   * If duplicate found, keeps the more detailed (longer) error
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
        console.log('[MobileBrowserUseAgent] Replacing with more detailed error:', error.message.slice(0, 100))
        this.errorStore[duplicateIndex] = error
        return true
      }
      console.log('[MobileBrowserUseAgent] Skipping duplicate (existing has more detail):', error.message.slice(0, 100))
      return false
    }

    this.errorStore.push(error)
    console.log('[MobileBrowserUseAgent] Stored error:', error.message.slice(0, 100), `(${this.errorStore.length} total)`)
    return true
  }

  /**
   * Extract filename from error message for deduplication
   */
  private extractFileFromMessage(message: string): string | null {
    // Pattern: file.tsx:123 or file.ts:123:45
    const match = message.match(/([a-zA-Z0-9_-]+\.[tj]sx?):\d+/)
    return match ? match[1] : null
  }

  /**
   * Format stored errors for ping response
   */
  private formatStoredErrors(): string {
    if (this.errorStore.length === 0) return ''

    if (this.errorStore.length === 1) {
      const err = this.errorStore[0]
      let result = err.message
      // Only include stack if it points to user code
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

    // Add stack of first error for context
    const userStack = this.filterStackToUserCode(this.errorStore[0].stack)
    if (userStack) {
      result += `\nFirst error stack:\n${userStack}`
    }

    return result.slice(0, 3000)
  }

  /**
   * Filter stack trace to only show user code lines
   */
  private filterStackToUserCode(stack?: string): string | null {
    if (!stack) return null

    const lines = stack.split('\n')
    const userCodeLines = lines.filter(line => {
      // Keep lines that reference mobile/src (user code)
      if (line.includes('/mobile/') || line.includes('/app/')) return true
      // Skip node_modules
      if (line.includes('node_modules')) return false
      // Skip internal babel/metro lines
      if (line.includes('@babel/') || line.includes('metro/')) return false
      return false
    })

    if (userCodeLines.length === 0) return null
    return userCodeLines.slice(0, 5).join('\n')
  }

  /**
   * Intercept fetch requests to capture network errors
   */
  private interceptNetworkErrors(): void {
    const originalFetch = window.fetch
    const agent = this
    window.fetch = async function(...args) {
      const [input, init] = args
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
      const method = init?.method || 'GET'

      try {
        const response = await originalFetch.apply(window, args)

        // Capture non-ok responses (4xx, 5xx)
        if (!response.ok) {
          const body = await response.clone().text()
          agent.networkErrors.push({
            url,
            status: response.status,
            body: body.slice(0, 1000),
            method,
          })
        }

        return response
      } catch (error) {
        // Capture network failures
        agent.networkErrors.push({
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
   * Intercept console.error to capture Expo/Metro errors
   */
  private interceptConsoleErrors(): void {
    const originalConsoleError = console.error
    const agent = this

    console.error = function(...args: unknown[]) {
      // Always call original first
      originalConsoleError.apply(console, args)

      // Get stack trace if first arg is an Error
      const firstArg = args[0]
      const stack = firstArg instanceof Error ? firstArg.stack : undefined

      // Convert args to string for analysis
      const message = args.map(arg => {
        if (arg instanceof Error) {
          return `${arg.name}: ${arg.message}`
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

      // Skip React Native internal warnings (very noisy)
      if (message.startsWith('Warning:') || message.includes('in RCTView')) {
        return
      }

      // Store all console.error calls in errorStore for structured output
      agent.addErrorToStore({
        message: message.slice(0, 2000),
        stack,
        timestamp: Date.now(),
        type: 'console_error'
      })

      // Also check if it's a specific Expo/Metro error pattern
      const expoError = agent.parseExpoError(message)
      if (expoError) {
        agent.expoErrors.push(expoError)
        console.log('[MobileBrowserUseAgent] Captured Expo error:', expoError.type, expoError.file)
      }
    }
  }

  /**
   * Parse Expo/Metro error patterns from console messages
   */
  private parseExpoError(message: string): ExpoError | null {
    // Metro bundler errors
    if (message.includes('[metro]') || message.includes('Metro Bundler')) {
      const fileMatch = message.match(/([a-zA-Z0-9_/.-]+\.[tj]sx?):(\d+)(?::(\d+))?/)
      return {
        type: 'metro_error',
        file: fileMatch ? fileMatch[1] : 'unknown',
        line: fileMatch ? parseInt(fileMatch[2]) : undefined,
        column: fileMatch && fileMatch[3] ? parseInt(fileMatch[3]) : undefined,
        message: message.slice(0, 500),
      }
    }

    // Expo errors
    if (message.includes('[expo]') || message.includes('ExpoRoot')) {
      const fileMatch = message.match(/([a-zA-Z0-9_/.-]+\.[tj]sx?):(\d+)/)
      return {
        type: 'expo_error',
        file: fileMatch ? fileMatch[1] : 'unknown',
        line: fileMatch ? parseInt(fileMatch[2]) : undefined,
        message: message.slice(0, 500),
      }
    }

    // Transform/compile errors
    if (message.includes('SyntaxError') || message.includes('Transform failed') || message.includes('Parse error')) {
      const fileMatch = message.match(/([a-zA-Z0-9_/.-]+\.[tj]sx?):(\d+)/)
      return {
        type: 'parse_error',
        file: fileMatch ? fileMatch[1] : 'unknown',
        line: fileMatch ? parseInt(fileMatch[2]) : undefined,
        message: message.slice(0, 500),
      }
    }

    // Module resolution errors
    if (message.includes('Unable to resolve') || message.includes('Module not found')) {
      const moduleMatch = message.match(/Unable to resolve ['""]([^'"]+)['""]/i) ||
                          message.match(/Module not found[:\s]+([^\s]+)/i)
      return {
        type: 'module_error',
        file: moduleMatch ? moduleMatch[1] : 'unknown',
        message: message.slice(0, 500),
      }
    }

    return null
  }

  /**
   * Get error message from React error boundary
   */
  private getErrorBoundaryMessage(): string | undefined {
    const errorBoundary = document.querySelector('[data-error-boundary="true"]')
    if (errorBoundary) {
      return errorBoundary.getAttribute('data-error-message') || 'Unknown error'
    }
    return undefined
  }

  destroy(): void {
    if (this.cleanupFn) {
      this.cleanupFn()
      this.cleanupFn = null
    }
    this.clearAllHighlights()
  }
}
