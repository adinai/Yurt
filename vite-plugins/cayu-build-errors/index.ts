/**
 * Cayu Build Errors Plugin
 *
 * Captures Vite build errors and ESLint errors, writes them to log files
 * so Claude can read them without running commands directly.
 *
 * - Build errors: log/vite_build_errors.json
 * - ESLint errors: log/eslint_errors.json
 *
 * Usage: Add to vite.config.ts plugins array
 */

import type { Plugin, Rollup, ViteDevServer } from 'vite'
import fs from 'fs'
import path from 'path'

interface BuildError {
  type: 'build_error' | 'transform_error' | 'resolve_error'
  message: string
  file?: string
  line?: number
  column?: number
  code?: string
  frame?: string
  timestamp: string
}

interface EslintError {
  type: 'eslint_error' | 'eslint_warning'
  ruleId: string | null
  message: string
  file: string
  line: number
  column: number
  timestamp: string
}

// Cache ESLint instance to avoid re-initialization on every file
let eslintInstance: any = null
let eslintLoadAttempted = false

/**
 * Write build error to log file
 */
function writeErrorToLog(error: BuildError): void {
  const logDir = path.resolve(process.cwd(), 'log')
  const logFile = path.join(logDir, 'vite_build_errors.json')

  // Ensure log directory exists
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true })
  }

  // Read existing errors or start fresh
  let errors: BuildError[] = []
  if (fs.existsSync(logFile)) {
    try {
      errors = JSON.parse(fs.readFileSync(logFile, 'utf-8'))
    } catch {
      errors = []
    }
  }

  // Add new error (keep last 10)
  errors.push(error)
  if (errors.length > 10) {
    errors = errors.slice(-10)
  }

  // Write to file
  fs.writeFileSync(logFile, JSON.stringify(errors, null, 2))
  console.log('[cayu-build-errors] Error logged to:', logFile)
}

/**
 * Clear the error log (called on successful build)
 */
function clearErrorLog(): void {
  const logFile = path.resolve(process.cwd(), 'log', 'vite_build_errors.json')
  if (fs.existsSync(logFile)) {
    fs.unlinkSync(logFile)
  }
}

/**
 * Write ESLint errors to log file (per-file, replaces previous errors for that file)
 */
function writeEslintErrorsToLog(errors: EslintError[], filePath: string): void {
  const logDir = path.resolve(process.cwd(), 'log')
  const logFile = path.join(logDir, 'eslint_errors.json')

  // Ensure log directory exists
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true })
  }

  // Read existing errors
  let allErrors: EslintError[] = []
  if (fs.existsSync(logFile)) {
    try {
      allErrors = JSON.parse(fs.readFileSync(logFile, 'utf-8'))
    } catch {
      allErrors = []
    }
  }

  // Remove old errors for this file
  allErrors = allErrors.filter(e => e.file !== filePath)

  // Add new errors for this file
  allErrors.push(...errors)

  // Keep only last 50 errors total
  if (allErrors.length > 50) {
    allErrors = allErrors.slice(-50)
  }

  // Write to file (or delete if no errors)
  if (allErrors.length > 0) {
    fs.writeFileSync(logFile, JSON.stringify(allErrors, null, 2))
  } else if (fs.existsSync(logFile)) {
    fs.unlinkSync(logFile)
  }
}

/**
 * Clear build errors for a specific file (when file compiles successfully)
 */
function clearBuildErrorsForFile(filePath: string): void {
  const logFile = path.resolve(process.cwd(), 'log', 'vite_build_errors.json')
  if (!fs.existsSync(logFile)) return

  try {
    let allErrors: BuildError[] = JSON.parse(fs.readFileSync(logFile, 'utf-8'))
    const filtered = allErrors.filter(e => e.file !== filePath)

    if (filtered.length > 0) {
      fs.writeFileSync(logFile, JSON.stringify(filtered, null, 2))
    } else {
      fs.unlinkSync(logFile)
    }
  } catch {
    // Ignore errors
  }
}

/**
 * Clear ESLint errors for a specific file (when file has no errors)
 */
function clearEslintErrorsForFile(filePath: string): void {
  const logFile = path.resolve(process.cwd(), 'log', 'eslint_errors.json')
  if (!fs.existsSync(logFile)) return

  try {
    let allErrors: EslintError[] = JSON.parse(fs.readFileSync(logFile, 'utf-8'))
    const filtered = allErrors.filter(e => e.file !== filePath)

    if (filtered.length > 0) {
      fs.writeFileSync(logFile, JSON.stringify(filtered, null, 2))
    } else {
      fs.unlinkSync(logFile)
    }
  } catch {
    // Ignore errors
  }
}

/**
 * Get or create ESLint instance
 */
async function getEslintInstance(): Promise<any> {
  if (eslintInstance) return eslintInstance
  if (eslintLoadAttempted) return null

  eslintLoadAttempted = true

  try {
    const { ESLint } = await import('eslint')
    eslintInstance = new ESLint({
      cache: true,
      cacheLocation: path.resolve(process.cwd(), 'node_modules/.cache/.eslintcache'),
    })
    return eslintInstance
  } catch {
    // ESLint not available
    return null
  }
}

/**
 * Run ESLint on a file and log errors
 * Uses lintFiles() to lint the original source file from disk,
 * not the transformed code (which has React Refresh injections)
 */
async function lintFile(filePath: string): Promise<void> {
  const eslint = await getEslintInstance()
  if (!eslint) return

  try {
    // Use lintFiles to lint the original source, not transformed code
    const results = await eslint.lintFiles([filePath])
    const result = results[0]

    if (result && result.messages.length > 0) {
      const errors: EslintError[] = result.messages.map((msg: any) => ({
        type: msg.severity === 2 ? 'eslint_error' : 'eslint_warning',
        ruleId: msg.ruleId,
        message: msg.message,
        file: filePath,
        line: msg.line,
        column: msg.column,
        timestamp: new Date().toISOString(),
      }))
      writeEslintErrorsToLog(errors, filePath)
      console.log(`[cayu-build-errors] ESLint: ${errors.length} issue(s) in ${path.basename(filePath)}`)
    } else {
      // No errors - clear any previous errors for this file
      clearEslintErrorsForFile(filePath)
    }
  } catch (err) {
    // Lint failed - might be syntax error, build errors will catch it
  }
}

/**
 * Parse a Rollup/Vite error into our BuildError format
 */
function parseError(error: Error | Rollup.RollupError): BuildError {
  const rollupError = error as Rollup.RollupError

  // Determine error type
  let type: BuildError['type'] = 'build_error'
  if (rollupError.pluginCode === 'PARSE_ERROR' ||
      error.message.includes('Unexpected token') ||
      error.message.includes('SyntaxError')) {
    type = 'transform_error'
  } else if (rollupError.code === 'UNRESOLVED_IMPORT' ||
             error.message.includes('Could not resolve') ||
             error.message.includes('Failed to resolve')) {
    type = 'resolve_error'
  }

  return {
    type,
    message: error.message,
    file: rollupError.loc?.file || rollupError.id,
    line: rollupError.loc?.line,
    column: rollupError.loc?.column,
    code: rollupError.code,
    frame: rollupError.frame,
    timestamp: new Date().toISOString(),
  }
}

/**
 * Vite plugin that captures build errors and runs ESLint
 */
export function cayuBuildErrors(): Plugin {
  return {
    name: 'cayu-build-errors',

    // Clear errors on build start
    buildStart() {
      clearErrorLog()
    },

    // Capture errors at build end (production builds)
    buildEnd(error) {
      if (error) {
        const buildError = parseError(error)
        writeErrorToLog(buildError)
      }
    },

    // Capture render errors (e.g., during code generation)
    renderError(error) {
      if (error) {
        const buildError = parseError(error)
        writeErrorToLog(buildError)
      }
    },

    // Capture dev-time transform errors (syntax errors, import errors, etc.)
    // Intercepts WebSocket error payloads that Vite sends to the client overlay
    configureServer(server: ViteDevServer) {
      const originalSend = server.ws.send.bind(server.ws)

      // Override send to intercept error payloads
      // Using 'any' for payload type because Vite's HotPayload union is complex
      // and we need to inspect multiple payload types
      server.ws.send = (payload: any) => {
        // Capture error payloads before they're sent to client
        if (payload?.type === 'error' && payload?.err) {
          const err = payload.err as { message: string; id?: string; loc?: { line: number; column: number }; frame?: string; plugin?: string }
          const buildError: BuildError = {
            type: 'transform_error',
            message: err.message,
            file: err.id,
            line: err.loc?.line,
            column: err.loc?.column,
            frame: err.frame,
            code: err.plugin,
            timestamp: new Date().toISOString(),
          }
          // Clear old errors for this file first to avoid duplicates on refresh
          if (buildError.file) {
            clearBuildErrorsForFile(buildError.file)
          }
          writeErrorToLog(buildError)
          console.log('[cayu-build-errors] Dev transform error:', buildError.file || buildError.message.slice(0, 100))
        }

        // Clear errors for files that compiled successfully (HMR update)
        if (payload?.type === 'update' && payload?.updates) {
          for (const update of payload.updates as Array<{ path: string }>) {
            // Convert URL path to file path
            const filePath = path.resolve(process.cwd(), update.path.replace(/^\//, ''))
            clearBuildErrorsForFile(filePath)
          }
        }

        return originalSend(payload)
      }
    },

    // Run ESLint on transformed files (only in dev mode for performance)
    async transform(_code: string, id: string) {
      // Only lint TypeScript/TSX files in app/frontend
      if (!id.includes('app/frontend')) return null
      if (!id.match(/\.(ts|tsx)$/)) return null
      if (id.includes('node_modules')) return null

      // Run ESLint on the original source file (not transformed code)
      lintFile(id)

      // Return null - we're not transforming, just linting
      return null
    },
  }
}

export default cayuBuildErrors
