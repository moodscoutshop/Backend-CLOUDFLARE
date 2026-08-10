/**
 * Debug-aware logger.
 *
 * Controlled by the DEBUG_MODE env var:
 *   - DEBUG_MODE=true  -> debug/info/log output is printed
 *   - anything else    -> debug/info/log are suppressed (kept server-side only)
 *
 * `warn` and `error` ALWAYS print, because operational problems must remain
 * visible in server logs regardless of debug mode. None of this output is ever
 * sent to the client; it only ever reaches the server console / log buffer.
 */

const noop = () => {};

/**
 * Create a logger instance bound to the worker's env.
 * @param {object} env - Cloudflare Worker env bindings
 * @returns {object} logger
 */
export function createLogger(env) {
  const DEBUG = String(env?.DEBUG_MODE || '').toLowerCase() === 'true';

  return {
    enabled: DEBUG,
    debug: DEBUG ? (...args) => console.log(...args) : noop,
    info: DEBUG ? (...args) => console.log(...args) : noop,
    log: DEBUG ? (...args) => console.log(...args) : noop,
    warn: (...args) => console.warn(...args),
    error: (...args) => console.error(...args),
  };
}

// Default logger (debug off) — used for module-level imports
const logger = {
  enabled: false,
  debug: noop,
  info: noop,
  log: noop,
  warn: (...args) => console.warn(...args),
  error: (...args) => console.error(...args),
};

export default logger;
