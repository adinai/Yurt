/**
 * Vite Error Detection Module
 *
 * Detects and parses Vite-specific errors from console output and error messages.
 * Used by browser-use-agent to capture build/HMR errors for Claude to fix.
 */

export interface ViteError {
  type: 'parse_error' | 'compile_error' | 'hmr_error' | 'module_error' | 'entrypoint_error'
  file: string
  line?: number
  column?: number
  message: string
  codeContext?: string
  fullError: string
}

// Patterns that indicate a Vite-related error
const VITE_ERROR_PATTERNS = [
  /\[vite\]/i,
  /Internal Server Error/,
  /does not provide an export named/,
  /Transform failed/,
  /Failed to parse/,
  /Could not load/,
  /Unexpected token/,
  /Failed to resolve import/,
  /The requested module.*does not provide an export/,
  /SyntaxError:/,
  /Pre-transform error:/,
  /\[plugin:vite:/,
]

// Extract file path from various error formats
const FILE_PATH_PATTERNS = [
  // Vite format: /path/to/file.tsx:10:5
  /(?:\/[\w.-]+)+\.(?:tsx?|jsx?|vue|svelte)(?::(\d+)(?::(\d+))?)?/,
  // Vite internal error format
  /(?:file|at)\s+(?:")?([^"\s]+\.(?:tsx?|jsx?|vue|svelte))(?:")?(?::(\d+)(?::(\d+))?)?/i,
  // Transform error format
  /Transform failed.*?([^"\s]+\.(?:tsx?|jsx?|vue|svelte))/i,
  // Could not load format
  /Could not load\s+([^"\s(]+)/i,
]

/**
 * Check if a message is likely a Vite error
 */
export function isViteError(message: string): boolean {
  return VITE_ERROR_PATTERNS.some(pattern => pattern.test(message))
}

/**
 * Extract file path and line/column from error message
 */
function extractFileInfo(message: string): { file: string; line?: number; column?: number } | null {
  for (const pattern of FILE_PATH_PATTERNS) {
    const match = message.match(pattern)
    if (match) {
      const filePath = match[0].includes(':')
        ? match[0].split(':')[0]
        : match[1] || match[0]

      // Extract line and column if present
      const lineColMatch = message.match(new RegExp(`${filePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+)(?::(\\d+))?`))
      if (lineColMatch) {
        return {
          file: filePath,
          line: parseInt(lineColMatch[1], 10),
          column: lineColMatch[2] ? parseInt(lineColMatch[2], 10) : undefined,
        }
      }

      return { file: filePath }
    }
  }

  // Try to find any .tsx/.ts/.jsx/.js file reference
  const anyFileMatch = message.match(/([^\s"']+\.(?:tsx?|jsx?))/)
  if (anyFileMatch) {
    return { file: anyFileMatch[1] }
  }

  return null
}

/**
 * Determine the type of Vite error
 */
function determineErrorType(message: string): ViteError['type'] {
  const lowerMessage = message.toLowerCase()

  if (lowerMessage.includes('unexpected token') ||
      lowerMessage.includes('syntaxerror') ||
      lowerMessage.includes('failed to parse')) {
    return 'parse_error'
  }

  if (lowerMessage.includes('does not provide an export') ||
      lowerMessage.includes('failed to resolve import') ||
      lowerMessage.includes('could not load')) {
    return 'module_error'
  }

  if (lowerMessage.includes('[hmr]') ||
      lowerMessage.includes('hmr update')) {
    return 'hmr_error'
  }

  if (lowerMessage.includes('transform failed') ||
      lowerMessage.includes('pre-transform error')) {
    return 'compile_error'
  }

  if (lowerMessage.includes('entrypoint') ||
      lowerMessage.includes('viteruby')) {
    return 'entrypoint_error'
  }

  return 'compile_error'
}

/**
 * Extract a concise error message
 */
function extractErrorMessage(fullError: string): string {
  // Try to find the core error message
  const patterns = [
    // "SyntaxError: message"
    /SyntaxError:\s*(.+?)(?:\n|$)/i,
    // "Error: message"
    /Error:\s*(.+?)(?:\n|$)/i,
    // "[vite] message"
    /\[vite\]\s*(.+?)(?:\n|$)/i,
    // "does not provide an export named 'X'"
    /(does not provide an export named '[^']+')/i,
    // "Unexpected token X"
    /(Unexpected token[^\n]+)/i,
    // "Failed to resolve import X"
    /(Failed to resolve import[^\n]+)/i,
  ]

  for (const pattern of patterns) {
    const match = fullError.match(pattern)
    if (match) {
      return match[1].trim()
    }
  }

  // Fallback: first line of error
  const firstLine = fullError.split('\n')[0].trim()
  return firstLine.length > 200 ? firstLine.slice(0, 200) + '...' : firstLine
}

/**
 * Extract code context if present in error
 */
function extractCodeContext(fullError: string): string | undefined {
  // Look for code snippet in error (usually indented or after ">" marker)
  const codeMatch = fullError.match(/(?:^|\n)([\s>]*\d+\s*\|[^\n]+(?:\n[\s>]*\d+\s*\|[^\n]+)*)/m)
  if (codeMatch) {
    return codeMatch[1].trim()
  }

  // Look for inline code markers
  const inlineMatch = fullError.match(/`([^`]+)`/)
  if (inlineMatch) {
    return inlineMatch[1]
  }

  return undefined
}

/**
 * Parse a Vite error from a console message
 */
export function parseViteError(message: string): ViteError | null {
  if (!isViteError(message)) {
    return null
  }

  const fileInfo = extractFileInfo(message)
  const errorType = determineErrorType(message)
  const errorMessage = extractErrorMessage(message)
  const codeContext = extractCodeContext(message)

  return {
    type: errorType,
    file: fileInfo?.file || 'unknown',
    line: fileInfo?.line,
    column: fileInfo?.column,
    message: errorMessage,
    codeContext,
    fullError: message,
  }
}

/**
 * Format a Vite error for Claude to understand and fix
 */
export function formatViteErrorForClaude(error: ViteError): string {
  const parts: string[] = []

  // Header with error type
  const typeLabels: Record<ViteError['type'], string> = {
    parse_error: 'Syntax/Parse Error',
    compile_error: 'Compilation Error',
    hmr_error: 'HMR Error',
    module_error: 'Module Resolution Error',
    entrypoint_error: 'Entrypoint Error',
  }
  parts.push(`**${typeLabels[error.type]}**`)

  // File location
  let location = `File: \`${error.file}\``
  if (error.line) {
    location += `:${error.line}`
    if (error.column) {
      location += `:${error.column}`
    }
  }
  parts.push(location)

  // Error message
  parts.push(`\nError: ${error.message}`)

  // Code context if available
  if (error.codeContext) {
    parts.push(`\nCode context:\n\`\`\`\n${error.codeContext}\n\`\`\``)
  }

  return parts.join('\n')
}

/**
 * Parse a full-page Django error (debug page with traceback)
 */
export function parseDjangoPageError(bodyText: string): ViteError | null {
  // Check for Django error patterns
  // Django debug pages have format: "ExceptionType at /path/"
  const djangoErrorMatch = bodyText.match(/(\w+(?:Error|Exception))\s+at\s+\//)
  if (djangoErrorMatch) {
    // Extract error message from exception_value or first meaningful line
    const messageMatch = bodyText.match(/exception_value[:\s]*["']?([^"'\n]+)/i) ||
                         bodyText.match(/(?:Error|Exception)[:\s]+([^\n]+)/)
    const message = messageMatch ? messageMatch[1].trim() : djangoErrorMatch[1]

    // Try to extract file from traceback
    const fileMatch = bodyText.match(/File\s+"([^"]+\.py)"/)
    const file = fileMatch ? fileMatch[1] : 'unknown'

    return {
      type: 'compile_error',
      file,
      message,
      fullError: bodyText.slice(0, 2000),
    }
  }

  // Check for common Django exceptions
  const djangoExceptions = [
    /ImproperlyConfigured[:\s]*([^\n]+)/,
    /DoesNotExist[:\s]*([^\n]+)/,
    /OperationalError[:\s]*([^\n]+)/,
    /IntegrityError[:\s]*([^\n]+)/,
    /ValidationError[:\s]*([^\n]+)/,
  ]

  for (const pattern of djangoExceptions) {
    const match = bodyText.match(pattern)
    if (match) {
      return {
        type: 'compile_error',
        file: 'unknown',
        message: match[0].slice(0, 200),
        fullError: bodyText.slice(0, 2000),
      }
    }
  }

  // Check for DRF API errors
  if (bodyText.includes('"detail":') || bodyText.includes('"non_field_errors":')) {
    try {
      const jsonMatch = bodyText.match(/\{[^}]*"(?:detail|non_field_errors)"[^}]*\}/)
      if (jsonMatch) {
        const json = JSON.parse(jsonMatch[0])
        const message = json.detail || json.non_field_errors?.[0] || 'API Error'
        return {
          type: 'compile_error',
          file: 'api',
          message,
          fullError: bodyText.slice(0, 2000),
        }
      }
    } catch {
      // Not valid JSON, skip
    }
  }

  return null
}
