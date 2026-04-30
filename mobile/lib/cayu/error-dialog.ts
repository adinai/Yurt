/**
 * Error Dialog - Vanilla JS implementation (Mobile)
 *
 * Adapted from the web SDK's error-dialog.ts for mobile (Expo Web) context.
 * Shows a styled error dialog when frontend errors occur.
 *
 * Features:
 * - "Dismiss" button to close
 * - "Send to Chat" button to send error to Cayu platform
 * - Technical details expandable in development mode
 */

interface ErrorDetails {
  message: string
  stack?: string
  type?: string
  componentStack?: string
  source?: string
  line?: number
  column?: number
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
 * Strip ANSI escape codes from error messages (common in Metro bundler output)
 */
function stripAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '')
}

/**
 * Format error for Claude to understand
 */
function formatErrorForClaude(error: ErrorDetails): string {
  let msg = `## Frontend Error\n\n**Error:** ${stripAnsi(error.message)}\n\n`
  if (error.type) {
    msg += `**Type:** ${error.type}\n\n`
  }
  if (error.source) {
    let location = `**File:** \`${error.source}\``
    if (error.line) {
      location += `:${error.line}`
      if (error.column) {
        location += `:${error.column}`
      }
    }
    msg += location + '\n\n'
  }
  if (error.stack) {
    const shortStack = stripAnsi(error.stack).split('\n').slice(0, 6).join('\n')
    msg += `**Stack:**\n\`\`\`\n${shortStack}\n\`\`\``
  }
  if (error.componentStack) {
    const shortComponentStack = error.componentStack.split('\n').slice(0, 6).join('\n')
    msg += `\n\n**Component Stack:**\n\`\`\`\n${shortComponentStack}\n\`\`\``
  }
  return msg
}

/**
 * Build the error dialog DOM using safe DOM methods.
 * All user-provided text is set via textContent (not innerHTML) to prevent XSS.
 */
function buildDialogDOM(cleanMessage: string, stack: string | undefined): HTMLDivElement {
  const dialog = document.createElement('div')
  dialog.id = 'cayu-error-dialog'
  dialog.setAttribute('role', 'alertdialog')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('aria-labelledby', 'cayu-error-title')

  // Add styles
  const style = document.createElement('style')
  style.textContent = `
    @keyframes cayu-fade-in { from { opacity: 0; } to { opacity: 1; } }
    @keyframes cayu-slide-in { from { opacity: 0; transform: scale(0.95) translateY(-10px); } to { opacity: 1; transform: scale(1) translateY(0); } }
    @keyframes cayu-fade-out { from { opacity: 1; } to { opacity: 0; } }
    #cayu-error-dialog .cayu-backdrop { animation: cayu-fade-in 0.15s ease-out; }
    #cayu-error-dialog .cayu-content { animation: cayu-slide-in 0.2s ease-out; }
    #cayu-error-dialog.cayu-closing .cayu-backdrop { animation: cayu-fade-out 0.15s ease-in forwards; }
    #cayu-error-dialog.cayu-closing .cayu-content { animation: cayu-fade-out 0.15s ease-in forwards; }
  `
  dialog.appendChild(style)

  // Backdrop
  const backdrop = document.createElement('div')
  backdrop.className = 'cayu-backdrop'
  backdrop.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:99999;padding:1rem;font-family:system-ui,-apple-system,sans-serif;'
  dialog.appendChild(backdrop)

  // Content card
  const content = document.createElement('div')
  content.className = 'cayu-content'
  content.style.cssText = 'background:white;border-radius:0.5rem;max-width:32rem;width:100%;box-shadow:0 25px 50px -12px rgba(0,0,0,0.25);max-height:90vh;overflow:hidden;display:flex;flex-direction:column;'
  backdrop.appendChild(content)

  // Header
  const header = document.createElement('div')
  header.style.cssText = 'padding:1.5rem;border-bottom:1px solid #e5e7eb;flex-shrink:0;'
  const headerRow = document.createElement('div')
  headerRow.style.cssText = 'display:flex;align-items:center;gap:0.75rem;'
  const iconWrap = document.createElement('div')
  iconWrap.style.cssText = 'background:#fee2e2;border-radius:9999px;padding:0.5rem;flex-shrink:0;'
  const iconSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  iconSvg.setAttribute('style', 'width:1.25rem;height:1.25rem;color:#dc2626;')
  iconSvg.setAttribute('fill', 'none')
  iconSvg.setAttribute('viewBox', '0 0 24 24')
  iconSvg.setAttribute('stroke', 'currentColor')
  const iconPath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  iconPath.setAttribute('stroke-linecap', 'round')
  iconPath.setAttribute('stroke-linejoin', 'round')
  iconPath.setAttribute('stroke-width', '2')
  iconPath.setAttribute('d', 'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z')
  iconSvg.appendChild(iconPath)
  iconWrap.appendChild(iconSvg)
  headerRow.appendChild(iconWrap)
  const titleWrap = document.createElement('div')
  const title = document.createElement('h2')
  title.id = 'cayu-error-title'
  title.style.cssText = 'font-weight:600;color:#991b1b;margin:0;font-size:1.125rem;'
  title.textContent = 'Something went wrong'
  const subtitle = document.createElement('p')
  subtitle.style.cssText = 'color:#dc2626;font-size:0.875rem;margin:0.25rem 0 0 0;'
  subtitle.textContent = 'An error occurred'
  titleWrap.appendChild(title)
  titleWrap.appendChild(subtitle)
  headerRow.appendChild(titleWrap)
  header.appendChild(headerRow)
  content.appendChild(header)

  // Body
  const body = document.createElement('div')
  body.style.cssText = 'padding:1.5rem;overflow-y:auto;flex:1;'
  const msgBox = document.createElement('div')
  msgBox.style.cssText = 'background:#fef2f2;border-radius:0.375rem;padding:1rem;'
  const msgP = document.createElement('p')
  msgP.id = 'cayu-error-message'
  msgP.style.cssText = 'color:#991b1b;font-size:0.875rem;margin:0;word-break:break-word;white-space:pre-wrap;'
  msgP.textContent = cleanMessage
  msgBox.appendChild(msgP)
  body.appendChild(msgBox)

  if (stack) {
    const details = document.createElement('details')
    details.style.cssText = 'margin-top:1rem;'
    const summary = document.createElement('summary')
    summary.style.cssText = 'cursor:pointer;font-size:0.875rem;color:#6b7280;user-select:none;'
    summary.textContent = 'Technical details'
    details.appendChild(summary)
    const pre = document.createElement('pre')
    pre.style.cssText = 'margin-top:0.5rem;background:#f3f4f6;padding:0.75rem;border-radius:0.375rem;font-size:0.75rem;overflow:auto;max-height:8rem;white-space:pre-wrap;word-break:break-all;'
    pre.textContent = stripAnsi(stack)
    details.appendChild(pre)
    body.appendChild(details)
  }
  content.appendChild(body)

  // Footer
  const footer = document.createElement('div')
  footer.style.cssText = 'padding:1rem 1.5rem;border-top:1px solid #e5e7eb;display:flex;justify-content:flex-end;gap:0.5rem;flex-shrink:0;'

  const dismissBtn = document.createElement('button')
  dismissBtn.id = 'cayu-error-dismiss'
  dismissBtn.style.cssText = 'padding:0.5rem 1rem;border-radius:0.375rem;border:1px solid #d1d5db;background:white;cursor:pointer;font-size:0.875rem;font-weight:500;color:#374151;transition:background-color 0.15s;'
  dismissBtn.textContent = 'Dismiss'
  footer.appendChild(dismissBtn)

  const sendBtn = document.createElement('button')
  sendBtn.id = 'cayu-error-send'
  sendBtn.style.cssText = 'padding:0.5rem 1rem;border-radius:0.375rem;border:none;background:#dc2626;color:white;cursor:pointer;font-size:0.875rem;font-weight:500;display:flex;align-items:center;gap:0.5rem;transition:background-color 0.15s;'
  const sendSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  sendSvg.setAttribute('style', 'width:1rem;height:1rem;')
  sendSvg.setAttribute('fill', 'none')
  sendSvg.setAttribute('viewBox', '0 0 24 24')
  sendSvg.setAttribute('stroke', 'currentColor')
  const sendPath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  sendPath.setAttribute('stroke-linecap', 'round')
  sendPath.setAttribute('stroke-linejoin', 'round')
  sendPath.setAttribute('stroke-width', '2')
  sendPath.setAttribute('d', 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z')
  sendSvg.appendChild(sendPath)
  sendBtn.appendChild(sendSvg)
  sendBtn.appendChild(document.createTextNode('Send to Chat'))
  footer.appendChild(sendBtn)

  content.appendChild(footer)

  return dialog
}

/**
 * Show error dialog
 */
export function showErrorDialog(error: ErrorDetails): void {
  // Remove existing dialog if any (avoids duplicates)
  document.getElementById('cayu-error-dialog')?.remove()

  const cleanMessage = stripAnsi(error.message)
  const dialog = buildDialogDOM(cleanMessage, error.stack)

  document.body.appendChild(dialog)

  const dismissBtn = document.getElementById('cayu-error-dismiss')!
  const sendBtn = document.getElementById('cayu-error-send')!

  // Add hover effects
  dismissBtn.addEventListener('mouseenter', () => {
    dismissBtn.style.backgroundColor = '#f3f4f6'
  })
  dismissBtn.addEventListener('mouseleave', () => {
    dismissBtn.style.backgroundColor = 'white'
  })
  sendBtn.addEventListener('mouseenter', () => {
    sendBtn.style.backgroundColor = '#b91c1c'
  })
  sendBtn.addEventListener('mouseleave', () => {
    if (!sendBtn.dataset.sent) {
      sendBtn.style.backgroundColor = '#dc2626'
    }
  })

  // Animated close function
  const closeDialog = () => {
    dialog.classList.add('cayu-closing')
    setTimeout(() => dialog.remove(), 150)
  }

  dismissBtn.onclick = closeDialog

  // Close on backdrop click
  const backdrop = dialog.querySelector('.cayu-backdrop')
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      closeDialog()
    }
  })

  // Close on Escape key
  const handleEscape = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      closeDialog()
      document.removeEventListener('keydown', handleEscape)
    }
  }
  document.addEventListener('keydown', handleEscape)

  sendBtn.onclick = () => {
    // Dispatch event for cayu-mobile-sdk to handle sending to parent
    window.dispatchEvent(new CustomEvent('cayu:send-error-to-chat', {
      detail: { message: formatErrorForClaude(error) }
    }))

    // Update button to show success
    sendBtn.dataset.sent = 'true'
    sendBtn.textContent = ''
    const checkSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    checkSvg.setAttribute('style', 'width:1rem;height:1rem;')
    checkSvg.setAttribute('fill', 'none')
    checkSvg.setAttribute('viewBox', '0 0 24 24')
    checkSvg.setAttribute('stroke', 'currentColor')
    const checkPath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    checkPath.setAttribute('stroke-linecap', 'round')
    checkPath.setAttribute('stroke-linejoin', 'round')
    checkPath.setAttribute('stroke-width', '2')
    checkPath.setAttribute('d', 'M5 13l4 4L19 7')
    checkSvg.appendChild(checkPath)
    sendBtn.appendChild(checkSvg)
    sendBtn.appendChild(document.createTextNode('Sent!'))
    sendBtn.style.backgroundColor = '#16a34a'
    sendBtn.style.cursor = 'default'
    sendBtn.onclick = null

    // Auto-dismiss after showing success
    setTimeout(closeDialog, 1000)
  }
}

/**
 * Initialize error dialog listener
 * Listens for 'frontend-error' events and shows the dialog
 */
export function initErrorDialog(): void {
  window.addEventListener('frontend-error', ((event: CustomEvent<ErrorDetails>) => {
    showErrorDialog(event.detail)
  }) as EventListener)
}
