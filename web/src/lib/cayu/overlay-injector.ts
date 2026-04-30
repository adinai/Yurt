/**
 * Overlay Injector - Adds "Send to Chat" to external error overlays
 *
 * Injects "Send to Chat" buttons into:
 * - Vite error overlay (red screen with syntax/module errors)
 * - Django debug error pages (yellow/orange pages with tracebacks)
 * - Network error notifications (API failures)
 * - Blank page helper (floating button when page is empty)
 *
 * Uses MutationObserver to detect when these overlays appear.
 */

import { sendToParent, CayuMessageTypes, isInsideIframe } from './parent-messaging'

// Track which overlays we've already injected into
const injectedOverlays = new WeakSet<Element>()

/**
 * Create an SVG icon element
 */
function createIcon(type: 'chat' | 'check'): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.style.marginRight = '6px'

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  path.setAttribute('stroke-width', '2')

  if (type === 'chat') {
    path.setAttribute('d', 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z')
  } else {
    path.setAttribute('d', 'M5 13l4 4L19 7')
  }

  svg.appendChild(path)
  return svg
}

/**
 * Create the "Send to Chat" button element
 */
function createSendToChatButton(onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.appendChild(createIcon('chat'))
  button.appendChild(document.createTextNode('Send to Chat'))

  button.style.cssText = `
    display: inline-flex;
    align-items: center;
    padding: 8px 16px;
    background: #dc2626;
    color: white;
    border: none;
    border-radius: 6px;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    font-family: system-ui, -apple-system, sans-serif;
    margin-left: 8px;
    transition: background-color 0.15s;
  `

  button.addEventListener('mouseenter', () => {
    button.style.backgroundColor = '#b91c1c'
  })
  button.addEventListener('mouseleave', () => {
    if (!button.dataset.sent) {
      button.style.backgroundColor = '#dc2626'
    }
  })

  button.addEventListener('click', () => {
    onClick()

    // Update button to show success
    button.dataset.sent = 'true'
    button.textContent = ''
    button.appendChild(createIcon('check'))
    button.appendChild(document.createTextNode('Sent!'))
    button.style.backgroundColor = '#16a34a'
    button.style.cursor = 'default'
  })

  return button
}

/**
 * Extract error text from Vite overlay
 */
function extractViteErrorText(overlay: Element): string {
  // Vite overlay uses shadow DOM
  const shadowRoot = (overlay as HTMLElement).shadowRoot
  if (!shadowRoot) {
    return overlay.textContent || 'Unknown Vite error'
  }

  // Find the error message elements
  const messageEl = shadowRoot.querySelector('.message-body')
  const fileEl = shadowRoot.querySelector('.file')
  const frameEl = shadowRoot.querySelector('.frame')

  let errorText = '## Vite Error\n\n'

  if (fileEl?.textContent) {
    errorText += `**File:** \`${fileEl.textContent.trim()}\`\n\n`
  }

  if (messageEl?.textContent) {
    errorText += `**Error:** ${messageEl.textContent.trim()}\n\n`
  }

  if (frameEl?.textContent) {
    errorText += `**Code:**\n\`\`\`\n${frameEl.textContent.trim()}\n\`\`\`\n\n`
  }

  // Skip Vite's tip - it mentions keyboard shortcuts and config options not relevant here

  return errorText || 'Unknown Vite error'
}

/**
 * Inject "Send to Chat" button into Vite error overlay
 * Hides the Vite overlay and shows our styled dialog instead
 */
function injectIntoViteOverlay(overlay: Element): void {
  if (injectedOverlays.has(overlay)) return
  injectedOverlays.add(overlay)

  // Extract error info before hiding
  const errorText = extractViteErrorText(overlay)

  // Parse error for title and file location
  const lines = errorText.split('\n')
  let errorTitle = 'Build Error'
  let errorFile = ''
  let errorMessage = errorText

  // Try to extract a meaningful title and file from the error
  for (const line of lines) {
    if (line.includes('**Error:**')) {
      errorTitle = line.replace('**Error:**', '').trim()
    }
    if (line.includes('**File:**')) {
      errorFile = line.replace('**File:**', '').replace(/`/g, '').trim()
    }
  }

  // Hide the Vite overlay
  ;(overlay as HTMLElement).style.display = 'none'

  // Show our styled dialog (full details for display, concise for chat)
  const cleanedMessage = errorMessage.replace(/[#*`]/g, '').trim()
  showErrorDialog(errorTitle, cleanedMessage, () => {
    sendToParent(CayuMessageTypes.ERROR, {
      message: formatErrorForChat(errorTitle, errorFile ? `in ${errorFile}` : undefined, cleanedMessage),
      timestamp: Date.now()
    })
  })

  // Watch for overlay removal to clean up our dialog
  const observer = new MutationObserver(() => {
    if (!document.body.contains(overlay)) {
      document.getElementById('cayu-error-dialog')?.remove()
      observer.disconnect()
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })

  console.log('[OverlayInjector] Replaced Vite overlay with styled dialog')
}

/**
 * Clean up whitespace from error text (collapse multiple blank lines, trim)
 */
function cleanErrorText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')        // Normalize line endings
    .replace(/\n{3,}/g, '\n\n')    // Collapse 3+ newlines to 2
    .replace(/[ \t]+\n/g, '\n')    // Remove trailing spaces on lines
    .replace(/\n[ \t]+/g, '\n')    // Remove leading spaces on lines (except indentation we want)
    .trim()
}

/**
 * Format error message for chat with full details
 */
function formatErrorForChat(errorType: string, errorLocation?: string, errorMessage?: string): string {
  let message = `**${errorType}**`
  if (errorLocation) {
    message += `\n${errorLocation}`
  }
  if (errorMessage && errorMessage !== errorType) {
    // Include actual error details (truncated to avoid overwhelming)
    message += `\n\n${errorMessage.slice(0, 500)}`
  }
  return message
}

/**
 * Escape HTML to prevent XSS
 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

/**
 * Show error dialog (for Vite errors and Django errors)
 */
function showErrorDialog(errorTitle: string, errorMessage: string, onSend: () => void): void {
  // Remove existing dialogs if any
  document.getElementById('cayu-error-dialog')?.remove()

  // Inject animation styles if not already present
  if (!document.getElementById('cayu-dialog-styles')) {
    const style = document.createElement('style')
    style.id = 'cayu-dialog-styles'
    style.textContent = `
      @keyframes cayu-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes cayu-scale-in {
        from { opacity: 0; transform: scale(0.95); }
        to { opacity: 1; transform: scale(1); }
      }
    `
    document.head.appendChild(style)
  }

  const dialog = document.createElement('div')
  dialog.id = 'cayu-error-dialog'
  dialog.setAttribute('role', 'alertdialog')
  dialog.setAttribute('aria-modal', 'true')

  // Build dialog HTML safely
  const backdrop = document.createElement('div')
  backdrop.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:200001;padding:1rem;font-family:system-ui,-apple-system,sans-serif;animation:cayu-fade-in 0.15s ease-out;'

  const card = document.createElement('div')
  card.style.cssText = 'background:white;border-radius:0.5rem;max-width:32rem;width:100%;box-shadow:0 25px 50px -12px rgba(0,0,0,0.25);max-height:90vh;overflow:hidden;display:flex;flex-direction:column;animation:cayu-scale-in 0.15s ease-out;'

  // Header
  const header = document.createElement('div')
  header.style.cssText = 'padding:1.5rem;border-bottom:1px solid #e5e7eb;flex-shrink:0;'

  const headerContent = document.createElement('div')
  headerContent.style.cssText = 'display:flex;align-items:center;gap:0.75rem;'

  const iconWrapper = document.createElement('div')
  iconWrapper.style.cssText = 'background:#fee2e2;border-radius:9999px;padding:0.5rem;flex-shrink:0;'

  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('width', '20')
  icon.setAttribute('height', '20')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('fill', 'none')
  icon.setAttribute('stroke', '#dc2626')
  icon.setAttribute('stroke-width', '2')
  const iconPath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  iconPath.setAttribute('stroke-linecap', 'round')
  iconPath.setAttribute('stroke-linejoin', 'round')
  iconPath.setAttribute('d', 'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z')
  icon.appendChild(iconPath)
  iconWrapper.appendChild(icon)

  const titleWrapper = document.createElement('div')
  const title = document.createElement('h2')
  title.style.cssText = 'font-weight:600;color:#991b1b;margin:0;font-size:1.125rem;'
  title.textContent = 'Server Error'
  const subtitle = document.createElement('p')
  subtitle.style.cssText = 'color:#dc2626;font-size:0.875rem;margin:0.25rem 0 0 0;'
  subtitle.textContent = escapeHtml(errorTitle.slice(0, 100))
  titleWrapper.appendChild(title)
  titleWrapper.appendChild(subtitle)

  headerContent.appendChild(iconWrapper)
  headerContent.appendChild(titleWrapper)
  header.appendChild(headerContent)

  // Content
  const content = document.createElement('div')
  content.style.cssText = 'padding:1.5rem;overflow-y:auto;flex:1;'

  const errorBox = document.createElement('div')
  errorBox.style.cssText = 'background:#fef2f2;border-radius:0.375rem;padding:1rem;'

  const errorText = document.createElement('p')
  errorText.style.cssText = 'color:#991b1b;font-size:0.875rem;margin:0;word-break:break-word;white-space:pre-wrap;max-height:200px;overflow-y:auto;'
  errorText.textContent = errorMessage.slice(0, 1000)
  errorBox.appendChild(errorText)
  content.appendChild(errorBox)

  // Footer
  const footer = document.createElement('div')
  footer.style.cssText = 'padding:1rem 1.5rem;border-top:1px solid #e5e7eb;display:flex;justify-content:flex-end;gap:0.5rem;flex-shrink:0;'

  const dismissBtn = document.createElement('button')
  dismissBtn.style.cssText = 'padding:0.5rem 1rem;border-radius:0.375rem;border:1px solid #d1d5db;background:white;cursor:pointer;font-size:0.875rem;font-weight:500;color:#374151;transition:background-color 0.15s;'
  dismissBtn.textContent = 'Dismiss'
  dismissBtn.addEventListener('mouseenter', () => { dismissBtn.style.backgroundColor = '#f3f4f6' })
  dismissBtn.addEventListener('mouseleave', () => { dismissBtn.style.backgroundColor = 'white' })
  dismissBtn.onclick = () => dialog.remove()

  const sendBtn = document.createElement('button')
  sendBtn.style.cssText = 'padding:0.5rem 1rem;border-radius:0.375rem;border:none;background:#dc2626;color:white;cursor:pointer;font-size:0.875rem;font-weight:500;display:flex;align-items:center;gap:0.5rem;transition:background-color 0.15s;'

  const chatIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  chatIcon.setAttribute('width', '16')
  chatIcon.setAttribute('height', '16')
  chatIcon.setAttribute('viewBox', '0 0 24 24')
  chatIcon.setAttribute('fill', 'none')
  chatIcon.setAttribute('stroke', 'currentColor')
  chatIcon.setAttribute('stroke-width', '2')
  const chatPath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  chatPath.setAttribute('stroke-linecap', 'round')
  chatPath.setAttribute('stroke-linejoin', 'round')
  chatPath.setAttribute('d', 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z')
  chatIcon.appendChild(chatPath)
  sendBtn.appendChild(chatIcon)
  sendBtn.appendChild(document.createTextNode('Send to Chat'))

  sendBtn.addEventListener('mouseenter', () => { if (!sendBtn.dataset.sent) sendBtn.style.backgroundColor = '#b91c1c' })
  sendBtn.addEventListener('mouseleave', () => { if (!sendBtn.dataset.sent) sendBtn.style.backgroundColor = '#dc2626' })
  sendBtn.onclick = () => {
    onSend()
    sendBtn.dataset.sent = 'true'
    sendBtn.textContent = ''
    const checkIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    checkIcon.setAttribute('width', '16')
    checkIcon.setAttribute('height', '16')
    checkIcon.setAttribute('viewBox', '0 0 24 24')
    checkIcon.setAttribute('fill', 'none')
    checkIcon.setAttribute('stroke', 'currentColor')
    checkIcon.setAttribute('stroke-width', '2')
    const checkPath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    checkPath.setAttribute('stroke-linecap', 'round')
    checkPath.setAttribute('stroke-linejoin', 'round')
    checkPath.setAttribute('d', 'M5 13l4 4L19 7')
    checkIcon.appendChild(checkPath)
    sendBtn.appendChild(checkIcon)
    sendBtn.appendChild(document.createTextNode(' Sent!'))
    sendBtn.style.backgroundColor = '#16a34a'
    sendBtn.style.cursor = 'default'
    setTimeout(() => dialog.remove(), 1500)
  }

  footer.appendChild(dismissBtn)
  footer.appendChild(sendBtn)

  // Assemble
  card.appendChild(header)
  card.appendChild(content)
  card.appendChild(footer)
  backdrop.appendChild(card)
  dialog.appendChild(backdrop)


  document.body.appendChild(dialog)
}

// Track if we've already handled a full-page error
let fullPageErrorHandled = false

/**
 * Extract structured error info from a Django debug error page
 */
function extractDjangoError(): { errorType: string; errorMessage: string } {
  // Django debug page structure:
  // - <h1 id="summary">ExceptionType at /path/</h1>
  // - <pre class="exception_value">Error message</pre>
  // - <div id="traceback"> contains the traceback

  // Get error type from h1 or title
  let errorType = 'Server Error'
  const h1 = document.querySelector('#summary, h1')
  if (h1?.textContent) {
    // Extract just the exception type (before "at /path/")
    const match = h1.textContent.match(/^(\w+(?:Error|Exception|Warning)?)/i)
    if (match) {
      errorType = match[1]
    } else {
      errorType = h1.textContent.split(' at ')[0].trim()
    }
  }

  // Get error message from exception_value
  let errorMessage = ''
  const exceptionValue = document.querySelector('.exception_value, pre.exception_value')
  if (exceptionValue?.textContent) {
    errorMessage = cleanErrorText(exceptionValue.textContent).slice(0, 500)
  }

  // Try to get the location from the traceback
  const tracebackLocation = document.querySelector('.frame.source .fname, .context .fname')
  if (tracebackLocation?.textContent) {
    errorMessage = `${tracebackLocation.textContent.trim()}\n\n${errorMessage}`
  }

  // Fall back to body text if we couldn't extract structured info
  if (!errorMessage.trim()) {
    errorMessage = cleanErrorText(document.body?.innerText || 'An error occurred').slice(0, 1000)
  }

  return { errorType, errorMessage }
}

/**
 * Check if this is a Django debug error page
 */
function isDjangoErrorPage(): { isError: boolean; errorType?: string; errorMessage?: string } {
  // Django debug page indicators:
  // 1. Title like "NameError at /path/" or "ImproperlyConfigured"
  // 2. Element with id="summary"
  // 3. Element with class="exception_value"
  // 4. Django's specific CSS/structure

  const title = document.title || ''
  const hasSummary = !!document.querySelector('#summary')
  const hasExceptionValue = !!document.querySelector('.exception_value')
  const hasDjangoDebug = !!document.querySelector('#traceback, .meta, #requestinfo')

  // Common Python/Django error patterns
  const errorPatterns = [
    /\w+Error\s+at\s+\//i,           // "NameError at /path/"
    /\w+Exception\s+at\s+\//i,       // "ValidationException at /path/"
    /ImproperlyConfigured/i,
    /OperationalError/i,
    /IntegrityError/i,
    /DoesNotExist/i,
    /MultipleObjectsReturned/i,
    /PermissionDenied/i,
    /Http404/i,
    /SuspiciousOperation/i,
  ]

  // Check title and body for error patterns
  const bodyText = cleanErrorText(document.body?.innerText || '').slice(0, 500)

  for (const pattern of errorPatterns) {
    if (pattern.test(title) || pattern.test(bodyText)) {
      const { errorType, errorMessage } = extractDjangoError()
      return { isError: true, errorType, errorMessage }
    }
  }

  // Also check for Django-specific page structure
  if ((hasSummary || hasExceptionValue) && hasDjangoDebug) {
    const { errorType, errorMessage } = extractDjangoError()
    return { isError: true, errorType, errorMessage }
  }

  return { isError: false }
}

/**
 * Handle full-page Django error by showing our dialog and hiding the error page
 */
function handleDjangoError(errorType: string, errorMessage: string): void {
  if (fullPageErrorHandled) return
  fullPageErrorHandled = true

  // Hide the entire body content
  document.body.innerHTML = ''
  document.body.style.backgroundColor = '#f3f4f6'

  // Show our error dialog (full details for display, full details for chat too)
  showErrorDialog(errorType, errorMessage, () => {
    sendToParent(CayuMessageTypes.ERROR, {
      message: formatErrorForChat(errorType, errorMessage.split('\n')[0], errorMessage),
      timestamp: Date.now()
    })
  })

  console.log('[OverlayInjector] Handled Django error page')
}

/**
 * Check for and inject into any error overlays
 */
function checkForOverlays(): void {
  // Check for Vite error overlay
  const viteOverlay = document.querySelector('vite-error-overlay')
  if (viteOverlay) {
    injectIntoViteOverlay(viteOverlay)
  }

  // Check for Django debug error page
  const { isError, errorType, errorMessage } = isDjangoErrorPage()
  if (isError && errorType && errorMessage) {
    handleDjangoError(errorType, errorMessage)
  }
}

// =============================================================================
// NETWORK ERROR TRACKING
// =============================================================================

interface NetworkError {
  url: string
  status: number
  statusText: string
  method: string
  timestamp: number
  /** Response body - contains actual error message for 5xx errors */
  body?: string
  /** Extracted error type (e.g., "ValidationError", "PermissionDenied") */
  errorType?: string
}

// Store recent network errors
const recentNetworkErrors: NetworkError[] = []
const MAX_NETWORK_ERRORS = 10

/**
 * Extract error type and message from Django/DRF error response body
 * DRF returns JSON errors, Django returns HTML in development mode
 */
function extractDjangoApiError(body: string): { errorType?: string; errorMessage?: string } {
  // Try to parse as JSON first (DRF responses)
  try {
    const json = JSON.parse(body)

    // DRF error formats:
    // { "detail": "Not found." }
    // { "detail": { "message": "...", "code": "..." } }
    // { "non_field_errors": ["..."] }
    // { "field_name": ["error message"] }

    if (json.detail) {
      if (typeof json.detail === 'string') {
        return { errorType: 'API Error', errorMessage: json.detail }
      }
      if (json.detail.message) {
        return { errorType: json.detail.code || 'API Error', errorMessage: json.detail.message }
      }
    }

    if (json.non_field_errors) {
      return { errorType: 'Validation Error', errorMessage: json.non_field_errors.join(', ') }
    }

    // Field-specific errors
    const fieldErrors = Object.entries(json)
      .filter(([key]) => key !== 'detail')
      .map(([key, val]) => `${key}: ${Array.isArray(val) ? val.join(', ') : val}`)
      .join('; ')

    if (fieldErrors) {
      return { errorType: 'Validation Error', errorMessage: fieldErrors }
    }
  } catch {
    // Not JSON, try HTML parsing
  }

  // Common Python/Django error patterns in HTML
  const errorPatterns = [
    // Python exceptions: "NameError", "ValueError", "TypeError", etc.
    /(?:^|\s)((?:[A-Z][a-z]+)+(?:Error|Exception))(?:\s|:|$)/,
    // Django errors: "DoesNotExist", "MultipleObjectsReturned"
    /(DoesNotExist|MultipleObjectsReturned|PermissionDenied)/,
    // DRF errors: "AuthenticationFailed", "NotAuthenticated"
    /(AuthenticationFailed|NotAuthenticated|MethodNotAllowed|NotFound)/,
  ]

  let errorType: string | undefined
  for (const pattern of errorPatterns) {
    const match = body.match(pattern)
    if (match) {
      errorType = match[1]
      break
    }
  }

  // Try to extract error message
  let errorMessage: string | undefined
  if (errorType) {
    const messageMatch = body.match(new RegExp(`${errorType.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[:\\s]+([^<\\n]+)`))
    if (messageMatch) {
      errorMessage = messageMatch[1].trim().slice(0, 200)
    }
  }

  return { errorType, errorMessage }
}

// Debounce timer for network error notifications
let networkErrorDebounceTimer: ReturnType<typeof setTimeout> | null = null
let pendingNetworkError: NetworkError | null = null
const NETWORK_ERROR_DEBOUNCE_MS = 3000

/**
 * Schedule showing a network error notification with debounce
 */
function scheduleNetworkErrorNotification(error: NetworkError): void {
  // Clear any pending notification
  if (networkErrorDebounceTimer) {
    clearTimeout(networkErrorDebounceTimer)
  }

  pendingNetworkError = error
  networkErrorDebounceTimer = setTimeout(() => {
    if (pendingNetworkError) {
      showNetworkErrorNotification(pendingNetworkError)
      pendingNetworkError = null
    }
    networkErrorDebounceTimer = null
  }, NETWORK_ERROR_DEBOUNCE_MS)
}

/**
 * Show a network error notification with "Send to Chat" option
 */
function showNetworkErrorNotification(error: NetworkError): void {
  // Don't show for successful requests or redirects
  if (error.status < 400) return

  // Remove existing notification if any
  document.getElementById('cayu-network-error-notification')?.remove()

  const notification = document.createElement('div')
  notification.id = 'cayu-network-error-notification'
  notification.style.cssText = `
    position: fixed;
    bottom: 20px;
    right: 20px;
    background: #1f2937;
    color: white;
    padding: 16px;
    border-radius: 8px;
    box-shadow: 0 10px 25px rgba(0,0,0,0.3);
    z-index: 99998;
    max-width: 400px;
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 14px;
    animation: slideIn 0.3s ease-out;
  `

  // Add animation styles
  if (!document.getElementById('cayu-notification-styles')) {
    const style = document.createElement('style')
    style.id = 'cayu-notification-styles'
    style.textContent = `
      @keyframes slideIn {
        from { transform: translateX(100%); opacity: 0; }
        to { transform: translateX(0); opacity: 1; }
      }
    `
    document.head.appendChild(style)
  }

  const title = document.createElement('div')
  title.style.cssText = 'font-weight: 600; margin-bottom: 8px; color: #f87171;'
  // Show extracted error type prominently, or fall back to generic message
  title.textContent = error.errorType
    ? `${error.errorType} (${error.status})`
    : `API Error: ${error.status} ${error.statusText}`
  notification.appendChild(title)

  const details = document.createElement('div')
  details.style.cssText = 'font-size: 12px; color: #9ca3af; margin-bottom: 12px; word-break: break-all;'
  // Show error message if we extracted more details, otherwise just URL
  if (error.errorType && error.statusText !== error.errorType) {
    details.textContent = `${error.statusText}\n${error.method} ${error.url}`
  } else {
    details.textContent = `${error.method} ${error.url}`
  }
  notification.appendChild(details)

  const buttonContainer = document.createElement('div')
  buttonContainer.style.cssText = 'display: flex; gap: 8px; justify-content: flex-end;'

  const dismissBtn = document.createElement('button')
  dismissBtn.textContent = 'Dismiss'
  dismissBtn.style.cssText = `
    padding: 6px 12px;
    border-radius: 4px;
    border: 1px solid #4b5563;
    background: transparent;
    color: #9ca3af;
    cursor: pointer;
    font-size: 12px;
  `
  dismissBtn.onclick = () => notification.remove()
  buttonContainer.appendChild(dismissBtn)

  const sendBtn = createSendToChatButton(() => {
    const errorText = formatNetworkErrorForChat(error)
    sendToParent(CayuMessageTypes.ERROR, {
      message: errorText,
      timestamp: Date.now()
    })
    setTimeout(() => notification.remove(), 1500)
  })
  sendBtn.style.marginLeft = '0'
  sendBtn.style.fontSize = '12px'
  sendBtn.style.padding = '6px 12px'
  buttonContainer.appendChild(sendBtn)

  notification.appendChild(buttonContainer)
  document.body.appendChild(notification)

  // Auto-dismiss after 10 seconds
  setTimeout(() => {
    if (document.body.contains(notification)) {
      notification.remove()
    }
  }, 10000)
}

/**
 * Format network error for Claude with actual error details
 */
function formatNetworkErrorForChat(error: NetworkError): string {
  // If we extracted a specific error type, show it prominently
  if (error.errorType) {
    return `**${error.errorType}**\n${error.method} ${error.url}\n${error.statusText !== error.errorType ? error.statusText : ''}`
  }
  return `**API Error: ${error.status} ${error.statusText}**\n${error.method} ${error.url}`
}

/**
 * Intercept fetch to capture network errors
 */
function interceptNetworkErrors(): void {
  const originalFetch = window.fetch
  window.fetch = async function(...args) {
    const [input, init] = args
    const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
    const method = init?.method || 'GET'

    try {
      const response = await originalFetch.apply(this, args)

      // Track failed responses (4xx, 5xx)
      if (!response.ok) {
        const error: NetworkError = {
          url,
          status: response.status,
          statusText: response.statusText,
          method,
          timestamp: Date.now()
        }

        // For server errors (5xx), capture the response body to extract actual error details
        if (response.status >= 500) {
          try {
            const body = await response.clone().text()
            error.body = body.slice(0, 2000) // Limit size

            // Extract Django/DRF error type and message from response
            const { errorType, errorMessage } = extractDjangoApiError(body)
            if (errorType) {
              error.errorType = errorType
              // Update statusText to be more informative
              error.statusText = errorMessage
                ? `${errorType}: ${errorMessage}`
                : errorType
            }
          } catch {
            // Couldn't read body, continue with basic error info
          }
        }

        recentNetworkErrors.push(error)
        if (recentNetworkErrors.length > MAX_NETWORK_ERRORS) {
          recentNetworkErrors.shift()
        }

        // Show notification for server errors (5xx) or not found (404) after debounce
        if (response.status >= 500 || response.status === 404) {
          scheduleNetworkErrorNotification(error)
        }
      }

      return response
    } catch (err) {
      // Network failure (no response at all)
      const error: NetworkError = {
        url,
        status: 0,
        statusText: 'Network Error',
        method,
        timestamp: Date.now()
      }
      recentNetworkErrors.push(error)
      scheduleNetworkErrorNotification(error)
      throw err
    }
  }
}

// =============================================================================
// BLANK PAGE DETECTION
// =============================================================================

let blankPageHelperShown = false

/**
 * Check if the page appears blank (no meaningful content)
 */
function isPageBlank(): boolean {
  // Don't flag as blank if page has spinners/loading indicators/skeletons
  // animate-spin: spinners, animate-pulse: skeleton loading states
  if (document.querySelector('.animate-spin, .animate-pulse, [data-loading], .loading, [data-skeleton]')) return false

  const mainContent = document.querySelector('main') ||
                      document.querySelector('#app') ||
                      document.querySelector('#root') ||
                      document.body

  if (!mainContent) return true

  // If the page has interactive or visual elements, it rendered successfully
  // (covers apps with minimal text like todo lists, dashboards with icons, etc.)
  const meaningfulElements = mainContent.querySelectorAll(
    'input, textarea, button, select, img, svg, canvas, video, table, form, [role="button"], [role="checkbox"], [role="listbox"]'
  )
  if (meaningfulElements.length >= 2) return false

  // Clone and remove our injected elements + scripts/styles to avoid counting their text
  const clone = mainContent.cloneNode(true) as HTMLElement
  clone.querySelector('#cayu-blank-page-helper')?.remove()
  clone.querySelector('#cayu-error-dialog')?.remove()
  clone.querySelector('#cayu-network-error-notification')?.remove()
  clone.querySelectorAll('script, style, noscript').forEach(el => el.remove())

  // Use textContent (not innerText) — innerText returns "" on detached DOM nodes
  // because it requires layout computation that only happens when attached to a document.
  const text = clone.textContent?.replace(/\s+/g, ' ').trim() || ''

  // Consider blank if less than 20 characters of text
  return text.length < 20
}

/**
 * Show floating help button for blank pages
 */
function showBlankPageHelper(): void {
  if (blankPageHelperShown) return
  if (document.getElementById('cayu-blank-page-helper')) return
  // Don't show if error dialog is already visible (it already explains the issue)
  if (document.getElementById('cayu-error-dialog')) return
  // Don't show if Vite overlay exists (we'll show our dialog for it)
  if (document.querySelector('vite-error-overlay')) return

  blankPageHelperShown = true

  const helper = document.createElement('div')
  helper.id = 'cayu-blank-page-helper'
  helper.style.cssText = `
    position: fixed;
    bottom: 20px;
    right: 20px;
    background: #fef3c7;
    border: 1px solid #f59e0b;
    color: #92400e;
    padding: 16px;
    border-radius: 8px;
    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
    z-index: 99997;
    max-width: 320px;
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 14px;
  `

  const title = document.createElement('div')
  title.style.cssText = 'font-weight: 600; margin-bottom: 8px; display: flex; align-items: center; gap: 8px;'
  title.textContent = 'Page appears blank'
  helper.appendChild(title)

  const message = document.createElement('div')
  message.style.cssText = 'font-size: 13px; margin-bottom: 12px; color: #78350f;'
  message.textContent = 'The page may have failed to render. Click below to report this issue.'
  helper.appendChild(message)

  const buttonContainer = document.createElement('div')
  buttonContainer.style.cssText = 'display: flex; gap: 8px; justify-content: flex-end;'

  const dismissBtn = document.createElement('button')
  dismissBtn.textContent = 'Dismiss'
  dismissBtn.style.cssText = `
    padding: 6px 12px;
    border-radius: 4px;
    border: 1px solid #d97706;
    background: transparent;
    color: #92400e;
    cursor: pointer;
    font-size: 12px;
  `
  dismissBtn.onclick = () => {
    helper.remove()
    blankPageHelperShown = false
  }
  buttonContainer.appendChild(dismissBtn)

  const reloadBtn = document.createElement('button')
  reloadBtn.textContent = 'Reload Page'
  reloadBtn.style.cssText = `
    padding: 6px 12px;
    border-radius: 4px;
    border: none;
    background: #3b82f6;
    color: white;
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    transition: background-color 0.15s;
  `
  reloadBtn.addEventListener('mouseenter', () => { reloadBtn.style.backgroundColor = '#2563eb' })
  reloadBtn.addEventListener('mouseleave', () => { reloadBtn.style.backgroundColor = '#3b82f6' })
  reloadBtn.onclick = () => {
    window.location.reload()
  }
  buttonContainer.appendChild(reloadBtn)

  const sendBtn = createSendToChatButton(() => {
    const errorText = formatBlankPageForChat()
    sendToParent(CayuMessageTypes.ERROR, {
      message: errorText,
      timestamp: Date.now()
    })
    setTimeout(() => {
      helper.remove()
      blankPageHelperShown = false
    }, 1500)
  })
  sendBtn.style.marginLeft = '0'
  sendBtn.style.fontSize = '12px'
  sendBtn.style.padding = '6px 12px'
  buttonContainer.appendChild(sendBtn)

  helper.appendChild(buttonContainer)
  document.body.appendChild(helper)
}

/**
 * Hide blank page helper
 */
function hideBlankPageHelper(): void {
  const helper = document.getElementById('cayu-blank-page-helper')
  if (helper) {
    helper.remove()
    blankPageHelperShown = false
  }
}

/**
 * Format blank page info for Claude (concise - Claude can check logs for details)
 */
function formatBlankPageForChat(): string {
  return `**Blank Page**\n${window.location.pathname}${window.location.search}`
}

/**
 * Start monitoring for blank pages
 */
function startBlankPageMonitor(): void {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null

  // Check when content changes (with debounce to avoid false positives during transitions)
  const observer = new MutationObserver(() => {
    // Debounce: wait for DOM to settle before checking
    // This prevents false positives during search/filter operations where
    // content briefly transitions through loading states
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      if (isPageBlank()) {
        showBlankPageHelper()
      } else {
        hideBlankPageHelper()
      }
    }, 500) // Wait 500ms after last mutation before checking
  })

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true
  })

  // Initial check after a delay (give the page time to render)
  setTimeout(() => {
    if (isPageBlank()) {
      showBlankPageHelper()
    }
  }, 1000)
}

/**
 * Initialize overlay injection - watches for error overlays to appear
 */
export function initOverlayInjector(): void {
  // Only run inside iframe
  if (!isInsideIframe()) return

  // Check immediately in case overlay already exists
  checkForOverlays()

  // Start network error interception
  interceptNetworkErrors()

  // Start blank page monitoring
  startBlankPageMonitor()

  // Watch for overlays being added to the DOM
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node instanceof Element) {
          // Check if this node is a Vite error overlay
          if (node.tagName === 'VITE-ERROR-OVERLAY') {
            injectIntoViteOverlay(node)
          }
          // Also check children
          const viteOverlay = node.querySelector('vite-error-overlay')
          if (viteOverlay) {
            injectIntoViteOverlay(viteOverlay)
          }
        }
      }
    }
  })

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  })

  console.log('[OverlayInjector] Initialized')
}
