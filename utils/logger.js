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

const DEBUG = String(process.env.DEBUG_MODE).toLowerCase() === 'true';

const noop = () => {};

const logger = {
  enabled: DEBUG,
  // Verbose, developer-facing output — hidden unless DEBUG_MODE is on.
  debug: DEBUG ? (...args) => console.log(...args) : noop,
  info: DEBUG ? (...args) => console.log(...args) : noop,
  log: DEBUG ? (...args) => console.log(...args) : noop,
  // Always visible.
  warn: (...args) => console.warn(...args),
  error: (...args) => console.error(...args),
};

module.exports = logger;
