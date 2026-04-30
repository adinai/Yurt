/**
 * Error Telemetry - Captures browser errors for browser-use-agent
 *
 * Dispatches 'frontend-error' events that browser-use-agent listens to,
 * allowing Claude to see frontend errors via browser automation.
 *
 * Captures:
 * - console.error() calls
 * - Vite errors (parse errors, module errors, HMR errors)
 * - Uncaught exceptions (window.onerror)
 * - Unhandled promise rejections
 * - React ErrorBoundary errors (via reportError())
 *
 * IMPORTANT: Early error handling is set up immediately at module load time
 * to catch errors that occur during module evaluation (before initErrorTelemetry is called).
 */

import { parseViteError } from './vite-error-detector'

interface ErrorReport {
  type: 'console_error' | 'uncaught_exception' | 'unhandled_rejection' | 'react_error'
  severity: 'error' | 'warning'
  message: string
  stack?: string
  source?: string
  line?: number
  column?: number
  componentStack?: string
  url: string
  userAgent: string
  timestamp: string
}

// Queue errors during initial load before we can send them
let errorQueue: ErrorReport[] = []
let isInitialized = false

// Queue for early errors caught before full initialization
// These are processed when initErrorTelemetry() is called
interface EarlyError {
  message: string
  stack?: string
  source?: string
  line?: number
  column?: number
}
let earlyErrorQueue: EarlyError[] = []

// =============================================================================
// EARLY ERROR HANDLERS - run immediately at module load time
// These catch errors that occur during module evaluation, BEFORE
// initErrorTelemetry() is called (which happens on DOMContentLoaded).
// =============================================================================

// Early handler for uncaught errors
window.addEventListener('error', (event) => {
  // Skip resource loading errors (images, scripts, etc.)
  if (!event.error) return

  const source = event.filename
  const stack = event.error?.stack

  if (!isInitialized) {
    // Queue for later processing when initErrorTelemetry() is called
    earlyErrorQueue.push({
      message: event.message,
      stack,
      source,
      line: event.lineno,
      column: event.colno,
    })
    // Track file immediately so HMR can clear dialog even if init hasn't happened
    // setErroredFile is defined below but hoisted
    setErroredFileFromError(source, stack)
    console.log('[ErrorTelemetry] Early error captured (will show dialog on init):', event.message)
  } else {
    // Already initialized - process immediately (this replaces the handler in initErrorTelemetry)
    // Track file for HMR dismiss
    setErroredFile(source, stack)
    const errorReport = createErrorReport('uncaught_exception', event.message, {
      stack,
      source,
      line: event.lineno,
      column: event.colno,
    })
    queueError(errorReport, true) // Show dialog for uncaught exceptions
  }
})

// Temporary file tracker for early errors (before setErroredFile is available)
let earlyErroredFile: string | null = null
function setErroredFileFromError(source?: string, stack?: string) {
  // Try source first (event.filename)
  if (source) {
    const match = source.match(/\/app\/frontend\/(.+?\.[tj]sx?)/)
    if (match) {
      earlyErroredFile = match[0]
      console.log('[ErrorTelemetry] Early error file tracked:', earlyErroredFile)
      return
    }
  }
  // Fall back to stack trace
  if (stack) {
    const stackMatch = stack.match(/\/app\/frontend\/(.+?\.[tj]sx?)/)
    if (stackMatch) {
      earlyErroredFile = stackMatch[0]
      console.log('[ErrorTelemetry] Early error file tracked:', earlyErroredFile)
    }
  }
}

// Track files with active errors (for HMR dismiss logic)
// Exported so HMR listener can access it
export let erroredFile: string | null = null

/**
 * Extract file path from error source or stack trace
 * Normalizes to relative path for HMR matching
 */
function extractFileFromError(source?: string, stack?: string): string | null {
  // Try source first (event.filename)
  if (source) {
    // Extract relative path from URL like "http://localhost:3036/web/src/pages/Show.tsx"
    const match = source.match(/\/app\/frontend\/(.+?\.[tj]sx?)/)
    if (match) {
      return match[0] // Returns /web/src/pages/Show.tsx
    }
  }

  // Fall back to stack trace
  if (stack) {
    // Stack trace format: "at Component (http://localhost:3036/web/src/pages/Show.tsx:42:15)"
    const stackMatch = stack.match(/\/app\/frontend\/(.+?\.[tj]sx?)/)
    if (stackMatch) {
      return stackMatch[0]
    }
  }

  return null
}

/**
 * Set the errored file for HMR dismiss tracking
 * Accepts either a direct file path or source URL + stack trace to extract from
 */
function setErroredFile(source?: string, stack?: string) {
  // If source already looks like a path (starts with /), use it directly
  if (source && source.startsWith('/')) {
    erroredFile = source
    console.log('[ErrorTelemetry] Tracking errored file (direct):', erroredFile)
    return
  }

  // Otherwise extract from URL/stack
  const file = extractFileFromError(source, stack)
  if (file) {
    erroredFile = file
    console.log('[ErrorTelemetry] Tracking errored file (extracted):', erroredFile)
  }
}

// Error queue for tracking (no longer sent to server - browser-use-agent captures via events)
let sendTimeout: ReturnType<typeof setTimeout> | null = null
const DEBOUNCE_MS = 1000

/**
 * Clear queued errors (no longer sends to server - browser-use-agent captures via frontend-error events)
 */
function flushErrors() {
  errorQueue = []
}

/**
 * Queue an error and optionally dispatch frontend-error event for browser-use-agent
 */
function queueError(error: ErrorReport, showDialog: boolean = false) {
  errorQueue.push(error)

  // Debounce: clear queue periodically to avoid memory growth
  if (sendTimeout) clearTimeout(sendTimeout)
  sendTimeout = setTimeout(flushErrors, DEBOUNCE_MS)

  // Dispatch event for ErrorDialog to show UI and browser-use-agent to capture
  // Only show dialog for actionable errors (not every console.error from libraries)
  if (showDialog) {
    window.dispatchEvent(new CustomEvent('frontend-error', { detail: error }))
  }
}

/**
 * Format an error into a report
 */
function createErrorReport(
  type: ErrorReport['type'],
  message: string,
  options: Partial<ErrorReport> = {}
): ErrorReport {
  // console.error calls (including React dev warnings) are warnings, not blocking errors
  // Actual crashes (uncaught exceptions, unhandled rejections, React ErrorBoundary) are errors
  // Callers can override via options spread (e.g. Vite compile errors use type 'console_error' but are blocking)
  const severity = type === 'console_error' ? 'warning' : 'error'
  return {
    type,
    severity,
    message,
    url: window.location.href,
    userAgent: navigator.userAgent,
    timestamp: new Date().toISOString(),
    ...options,
  }
}

/**
 * Initialize error telemetry - call this once at app startup
 */
export function initErrorTelemetry() {
  if (isInitialized) return
  isInitialized = true

  // Process any early errors that were captured before initialization
  // These need to be shown to the user since they happened during module load
  if (earlyErrorQueue.length > 0) {
    console.log('[ErrorTelemetry] Processing', earlyErrorQueue.length, 'early errors')

    // Copy early errored file to main tracker for HMR dismiss
    if (earlyErroredFile) {
      erroredFile = earlyErroredFile
      console.log('[ErrorTelemetry] Transferred early errored file to main tracker:', erroredFile)
    }

    for (const earlyError of earlyErrorQueue) {
      const errorReport = createErrorReport('uncaught_exception', earlyError.message, {
        stack: earlyError.stack,
        source: earlyError.source,
        line: earlyError.line,
        column: earlyError.column,
      })
      queueError(errorReport, true) // Show dialog for early errors
    }
    earlyErrorQueue = []
  }

  // 1. Intercept console.error
  const originalConsoleError = console.error
  console.error = (...args: unknown[]) => {
    // Call original first
    originalConsoleError.apply(console, args)

    // Skip library errors that aren't actionable by user
    const firstArg = args[0]
    const errorStack = firstArg instanceof Error ? firstArg.stack : ''

    // html2canvas errors - screenshot library conflicts with Vite overlay
    if (errorStack?.includes('html2canvas')) {
      return
    }

    // Format the error message
    const message = args
      .map(arg => {
        if (arg instanceof Error) {
          return `${arg.name}: ${arg.message}`
        }
        if (typeof arg === 'object') {
          try {
            return JSON.stringify(arg)
          } catch {
            return String(arg)
          }
        }
        return String(arg)
      })
      .join(' ')

    // Get stack trace if first arg is an Error
    const stack = args[0] instanceof Error ? args[0].stack : undefined

    // Check if this is a Vite error
    const viteError = parseViteError(message)
    if (viteError) {
      // Track the errored file for HMR dismiss logic
      if (viteError.file && viteError.file !== 'unknown') {
        setErroredFile(viteError.file, stack)
      }

      const errorReport = createErrorReport('console_error', message, {
        severity: 'error', // Vite parse errors are blocking even though they come via console.error
        stack,
        source: viteError.file,
        line: viteError.line,
        column: viteError.column,
      })

      // Queue the error (no dialog - overlay-injector handles Vite errors)
      queueError(errorReport, false)

      // Always dispatch frontend-error so browser-use-agent stores it
      // (even if overlay-injector handles the UI separately)
      window.dispatchEvent(new CustomEvent('frontend-error', { detail: errorReport }))

      // Wait briefly for vite-error-overlay to appear
      // If no overlay/dialog appears, show our own dialog (runtime error case)
      setTimeout(() => {
        const overlayExists = document.querySelector('vite-error-overlay')
        const dialogExists = document.getElementById('cayu-error-dialog')

        if (!overlayExists && !dialogExists) {
          // No overlay appeared - this is a runtime error, trigger dialog UI
          window.dispatchEvent(new CustomEvent('frontend-error', { detail: errorReport }))
        }
      }, 150)
    } else {
      // Check if error originates from user code (not library/framework code)
      // by looking for app/frontend paths in the stack trace or if first arg is an Error
      const isFromUserCode = stack?.includes('/web/src/') ||
                             (args[0] instanceof Error && args[0].stack?.includes('/web/src/'))

      // Only show dialog for errors from user code (avoids library noise)
      // Also don't show if a dialog already exists
      const dialogExists = document.getElementById('cayu-error-dialog')

      const errorReport = createErrorReport('console_error', message, { stack })
      queueError(errorReport, isFromUserCode && !dialogExists)

      // Always dispatch frontend-error so browser-use-agent can capture ALL console.error calls
      // This is critical for debugging - browser-use-agent needs to see all errors regardless of source
      // (dialog visibility is controlled separately by isFromUserCode check above)
      window.dispatchEvent(new CustomEvent('frontend-error', { detail: errorReport }))
    }
  }

  // 2. Uncaught exceptions are handled by the unified handler at the top of this module
  // (it runs immediately at module load time to catch errors during module evaluation)

  // 3. Catch unhandled promise rejections (show dialog - these are user-actionable)
  window.addEventListener('unhandledrejection', (event) => {
    const error = event.reason
    const message = error instanceof Error
      ? `${error.name}: ${error.message}`
      : String(error)
    const stack = error instanceof Error ? error.stack : undefined

    const errorReport = createErrorReport('unhandled_rejection', message, { stack })
    queueError(errorReport, true)
  })

  // Clear error queue on page unload
  window.addEventListener('beforeunload', () => {
    errorQueue = []
  })

  // 4. Handle Vite HMR events
  if (import.meta.hot) {
    // Catch server-side compile errors (500 responses)
    // Note: We only log and track file here - overlay-injector.ts handles the UI
    // (it extracts detailed error info from vite-error-overlay element)
    import.meta.hot.on('vite:error', (payload: { err?: { message?: string; stack?: string; loc?: { file?: string } } }) => {
      console.log('[ErrorTelemetry] Vite compile error:', payload.err?.message)

      const errorReport = createErrorReport('console_error', payload.err?.message || 'Vite compile error', {
        severity: 'error', // Vite compile errors are blocking even though they come via console.error
        stack: payload.err?.stack,
        source: payload.err?.loc?.file,
      })

      // Track file for HMR dismiss
      if (payload.err?.loc?.file) {
        setErroredFile(payload.err.loc.file, payload.err.stack)
      }

      // Queue error but don't show dialog - overlay-injector handles vite-error-overlay UI
      queueError(errorReport, false)

      // Dispatch frontend-error so browser-use-agent stores it
      window.dispatchEvent(new CustomEvent('frontend-error', { detail: errorReport }))
    })

    // Auto-dismiss/reload when code is fixed
    import.meta.hot.on('vite:beforeUpdate', () => {
      // Check for error dialog
      const errorDialog = document.getElementById('cayu-error-dialog')
      const hasContent = hasPageContent()

      // If page is blank (React never mounted), always reload
      if (!hasContent) {
        console.log('[ErrorTelemetry] Page is blank, reloading')
        window.location.reload()
        return
      }

      // Page has content - if there's an error dialog, dismiss it (HMR will fix)
      if (errorDialog) {
        console.log('[ErrorTelemetry] HMR update incoming, dismissing error dialog')
        erroredFile = null
        earlyErroredFile = null
        errorDialog.classList.add('cayu-closing')
        setTimeout(() => errorDialog.remove(), 150)
      }
    })

    import.meta.hot.on('vite:beforeFullReload', () => {
      erroredFile = null
      earlyErroredFile = null
      document.getElementById('cayu-error-dialog')?.remove()
    })
  }
}

/**
 * Check if the page has actual content (React app mounted)
 */
function hasPageContent(): boolean {
  const main = document.querySelector('main')
  const app = document.querySelector('#app')
  const dataPage = document.querySelector('[data-page]')

  const container = main || app || dataPage
  if (!container) return false

  // Check for meaningful content (not just empty or loading spinner)
  const text = container.textContent?.trim() || ''
  return text.length > 50
}

/**
 * Manually report an error (e.g., from React ErrorBoundary)
 */
export function reportError(
  error: Error,
  componentStack?: string
) {
  queueError(createErrorReport('react_error', `${error.name}: ${error.message}`, {
    stack: error.stack,
    componentStack,
  }))
}

/**
 * Clear the error queue immediately
 */
export function flushErrorsNow() {
  if (sendTimeout) clearTimeout(sendTimeout)
  flushErrors()
}
