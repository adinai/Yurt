/**
 * Cayu Parent Messaging SDK
 *
 * Shared utilities for secure communication between the starter-base iframe
 * and the parent Cayu platform (cayu.ai).
 *
 * Provides:
 * - Origin validation for security
 * - Iframe detection
 * - Type-safe message sending/receiving
 */

// Allowed parent origins for security
const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/.*\.cayu\.ai$/,
  /^https:\/\/.*\.cayu\.app$/,
  /^https:\/\/.*\.fly\.dev$/,
  /^http:\/\/localhost:\d+$/,
  /^http:\/\/127\.0\.0\.1:\d+$/,
]

/**
 * Check if the current window is inside an iframe
 */
export function isInsideIframe(): boolean {
  return window.self !== window.top
}

/**
 * Validate if a message origin is from an allowed Cayu parent
 */
export function isAllowedOrigin(origin: string): boolean {
  return ALLOWED_ORIGIN_PATTERNS.some(pattern => pattern.test(origin))
}

/**
 * Send a message to the parent Cayu platform
 * Only sends if inside an iframe
 */
export function sendToParent(type: string, data?: unknown): void {
  if (!isInsideIframe()) return

  window.parent.postMessage(
    data !== undefined ? { type, data } : { type },
    '*'
  )
}

/**
 * Listen for messages from the parent Cayu platform
 * Automatically validates origin for security
 *
 * @param type - The message type to listen for
 * @param handler - Callback function when message is received
 * @returns Cleanup function to remove the listener
 */
export function listenFromParent<T = unknown>(
  type: string,
  handler: (data: T, event: MessageEvent) => void
): () => void {
  const messageHandler = (event: MessageEvent) => {
    // Security: Verify origin
    if (!isAllowedOrigin(event.origin)) {
      return
    }

    // Check message type
    if (event.data?.type === type) {
      handler(event.data.data ?? event.data.payload, event)
    }
  }

  window.addEventListener('message', messageHandler)

  return () => window.removeEventListener('message', messageHandler)
}

/**
 * Create a message listener that handles multiple message types
 *
 * @param handlers - Object mapping message types to handlers
 * @returns Cleanup function to remove the listener
 */
export function listenFromParentMultiple(
  handlers: Record<string, (data: unknown, event: MessageEvent) => void>
): () => void {
  const messageHandler = (event: MessageEvent) => {
    // Security: Verify origin
    if (!isAllowedOrigin(event.origin)) {
      return
    }

    const type = event.data?.type
    if (type && handlers[type]) {
      handlers[type](event.data.data ?? event.data.payload, event)
    }
  }

  window.addEventListener('message', messageHandler)

  return () => window.removeEventListener('message', messageHandler)
}

// Message type constants for type safety
export const CayuMessageTypes = {
  // Outbound (to parent)
  NAVIGATION: 'cayu:navigation',
  ON_LOGIN_PAGE: 'cayu:on-login-page',
  LEFT_LOGIN_PAGE: 'cayu:left-login-page',
  ELEMENT_SELECTED: 'ELEMENT_SELECTED',
  ERROR: 'cayu:error',
  BROWSER_RESULTS: 'cayu:browser-results',
  BROWSER_ACTION_PROGRESS: 'cayu:browser-action-progress',
  SET_VIEWPORT: 'cayu:set-viewport',
  SDK_READY: 'cayu:sdk-ready',
  BROWSER_PONG: 'cayu:browser-pong',
  ROUTES: 'cayu:routes',

  // Inbound (from parent)
  FILL_CREDENTIALS: 'cayu:fill-credentials',
  ENABLE_SELECTION_MODE: 'ENABLE_SELECTION_MODE',
  DISABLE_SELECTION_MODE: 'DISABLE_SELECTION_MODE',
  CLEAR_SELECTION: 'CLEAR_SELECTION',
  BROWSER_COMMAND: 'cayu:browser-command',
  BROWSER_CANCEL: 'cayu:browser-cancel',
  BROWSER_PING: 'cayu:browser-ping',
  NAVIGATE_TO: 'cayu:navigate-to',
} as const

/**
 * Send an error message to the parent Cayu platform
 * Convenience function for error reporting from error boundaries/dialogs
 */
export function sendErrorToParent(message: string): void {
  sendToParent(CayuMessageTypes.ERROR, {
    message,
    timestamp: Date.now()
  })
}
