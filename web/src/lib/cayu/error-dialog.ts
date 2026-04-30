/**
 * Error Dialog - Vanilla JS implementation
 *
 * Shows a styled error dialog when frontend errors occur.
 * Matches the shadcn design system but implemented without React dependencies.
 *
 * Features:
 * - "Dismiss" button to close
 * - "Send to Chat" button to send error to Cayu platform
 * - Technical details expandable in development mode
 */

import { parseViteError, formatViteErrorForClaude } from './vite-error-detector'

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
 * Format error for Claude to understand
 */
function formatErrorForClaude(error: ErrorDetails): string {
  // Check if this is a Vite error - use specialized formatting
  const viteError = parseViteError(error.message)
  if (viteError) {
    return `## Vite Error\n\n${formatViteErrorForClaude(viteError)}`
  }

  // Standard error formatting
  let msg = `## Frontend Error\n\n**Error:** ${error.message}\n\n`
  if (error.type) {
    msg += `**Type:** ${error.type}\n\n`
  }
  // Include file location if available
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
    const shortStack = error.stack.split('\n').slice(0, 6).join('\n')
    msg += `**Stack:**\n\`\`\`\n${shortStack}\n\`\`\``
  }
  if (error.componentStack) {
    const shortComponentStack = error.componentStack.split('\n').slice(0, 6).join('\n')
    msg += `\n\n**Component Stack:**\n\`\`\`\n${shortComponentStack}\n\`\`\``
  }
  return msg
}

/**
 * Show error dialog
 */
export function showErrorDialog(error: ErrorDetails): void {
  // Remove existing dialog if any (avoids duplicates)
  document.getElementById('cayu-error-dialog')?.remove()

  // Check if we're in development mode
  const isDev = typeof import.meta !== 'undefined' && (import.meta as any).env?.DEV === true

  const dialog = document.createElement('div')
  dialog.id = 'cayu-error-dialog'
  dialog.setAttribute('role', 'alertdialog')
  dialog.setAttribute('aria-modal', 'true')
  dialog.setAttribute('aria-labelledby', 'cayu-error-title')
  dialog.innerHTML = `
    <style>
      @keyframes cayu-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes cayu-slide-in {
        from { opacity: 0; transform: scale(0.95) translateY(-10px); }
        to { opacity: 1; transform: scale(1) translateY(0); }
      }
      @keyframes cayu-fade-out {
        from { opacity: 1; }
        to { opacity: 0; }
      }
      #cayu-error-dialog .cayu-backdrop {
        animation: cayu-fade-in 0.15s ease-out;
      }
      #cayu-error-dialog .cayu-content {
        animation: cayu-slide-in 0.2s ease-out;
      }
      #cayu-error-dialog.cayu-closing .cayu-backdrop {
        animation: cayu-fade-out 0.15s ease-in forwards;
      }
      #cayu-error-dialog.cayu-closing .cayu-content {
        animation: cayu-fade-out 0.15s ease-in forwards;
      }
    </style>
    <div class="cayu-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:99999;padding:1rem;font-family:system-ui,-apple-system,sans-serif;">
      <div class="cayu-content" style="background:white;border-radius:0.5rem;max-width:32rem;width:100%;box-shadow:0 25px 50px -12px rgba(0,0,0,0.25);max-height:90vh;overflow:hidden;display:flex;flex-direction:column;">
        <!-- Header -->
        <div style="padding:1.5rem;border-bottom:1px solid #e5e7eb;flex-shrink:0;">
          <div style="display:flex;align-items:center;gap:0.75rem;">
            <div style="background:#fee2e2;border-radius:9999px;padding:0.5rem;flex-shrink:0;">
              <svg style="width:1.25rem;height:1.25rem;color:#dc2626;" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
              </svg>
            </div>
            <div>
              <h2 id="cayu-error-title" style="font-weight:600;color:#991b1b;margin:0;font-size:1.125rem;">Something went wrong</h2>
              <p style="color:#dc2626;font-size:0.875rem;margin:0.25rem 0 0 0;">An error occurred</p>
            </div>
          </div>
        </div>

        <!-- Content -->
        <div style="padding:1.5rem;overflow-y:auto;flex:1;">
          <div style="background:#fef2f2;border-radius:0.375rem;padding:1rem;">
            <p id="cayu-error-message" style="color:#991b1b;font-size:0.875rem;margin:0;word-break:break-word;white-space:pre-wrap;">${escapeHtml(error.message)}</p>
          </div>
          ${isDev && error.stack ? `
            <details style="margin-top:1rem;">
              <summary style="cursor:pointer;font-size:0.875rem;color:#6b7280;user-select:none;">Technical details</summary>
              <pre style="margin-top:0.5rem;background:#f3f4f6;padding:0.75rem;border-radius:0.375rem;font-size:0.75rem;overflow:auto;max-height:8rem;white-space:pre-wrap;word-break:break-all;">${escapeHtml(error.stack)}</pre>
            </details>
          ` : ''}
        </div>

        <!-- Footer -->
        <div style="padding:1rem 1.5rem;border-top:1px solid #e5e7eb;display:flex;justify-content:flex-end;gap:0.5rem;flex-shrink:0;">
          <button id="cayu-error-dismiss" style="padding:0.5rem 1rem;border-radius:0.375rem;border:1px solid #d1d5db;background:white;cursor:pointer;font-size:0.875rem;font-weight:500;color:#374151;transition:background-color 0.15s;">Dismiss</button>
          <button id="cayu-error-send" style="padding:0.5rem 1rem;border-radius:0.375rem;border:none;background:#dc2626;color:white;cursor:pointer;font-size:0.875rem;font-weight:500;display:flex;align-items:center;gap:0.5rem;transition:background-color 0.15s;">
            <svg style="width:1rem;height:1rem;" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"/>
            </svg>
            Send to Chat
          </button>
        </div>
      </div>
    </div>
  `

  document.body.appendChild(dialog)

  // Add hover effects
  const dismissBtn = document.getElementById('cayu-error-dismiss')!
  const sendBtn = document.getElementById('cayu-error-send')!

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

  // Event handlers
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
    // Dispatch event for cayu-sdk to handle sending to parent
    window.dispatchEvent(new CustomEvent('cayu:send-error-to-chat', {
      detail: { message: formatErrorForClaude(error) }
    }))

    // Update button to show success
    sendBtn.dataset.sent = 'true'
    sendBtn.innerHTML = `
      <svg style="width:1rem;height:1rem;" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/>
      </svg>
      Sent!
    `
    sendBtn.style.backgroundColor = '#16a34a'
    sendBtn.style.cursor = 'default'
    sendBtn.onclick = null

    // Auto-dismiss after showing success
    setTimeout(closeDialog, 1000)
  }
}

/**
 * Initialize error dialog listener
 * Listens for 'frontend-error' events dispatched by error-telemetry.ts
 */
export function initErrorDialog(): void {
  window.addEventListener('frontend-error', ((event: CustomEvent<ErrorDetails>) => {
    showErrorDialog(event.detail)
  }) as EventListener)
}
