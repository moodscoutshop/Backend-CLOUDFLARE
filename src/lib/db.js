/**
 * Database client for Cloudflare Workers using @neondatabase/serverless.
 *
 * Provides the same `getClient()` interface used throughout the codebase so
 * existing route/service code needs minimal changes.
 *
 * Instead of TCP sockets (pg.Pool), this uses Neon's HTTP transport which
 * works natively in Cloudflare Workers.
 */

import { neon } from '@neondatabase/serverless';

/**
 * Create a getClient factory bound to the worker's env.
 *
 * @param {object} env - Cloudflare Worker env bindings
 * @returns {Function} getClient - async () => client wrapper
 */
export function createGetClient(env) {
  const connectionString = env.DB_CONNECTION_STRING || (typeof process !== 'undefined' ? process.env.DB_CONNECTION_STRING : undefined);
  let sql = null;
  if (connectionString) {
    sql = neon(connectionString);
  }

  /**
   * Returns a lightweight client wrapper compatible with existing code that
   * calls `client.query(...)` and `client.end()`.
   *
   * Under the hood, every `query()` call is a stateless HTTP request to Neon,
   * so there's no real connection to "end" — wrapper.end() is a no-op.
   */
  async function getClient() {
    return {
      /**
       * Run a parameterised query.
       * Signature: query(text, params?) => { rows, rowCount, ... }
       */
      query: async (text, params) => {
        // neon() tagged-template returns raw rows. For compatibility with
        // pg's Client.query() (which returns { rows, rowCount }), we wrap it.
        if (!sql) throw new Error("Database not configured. Please set DB_CONNECTION_STRING in your Cloudflare environment variables.");`n        const rows = await sql(text, params || []);
        return { rows, rowCount: rows.length };
      },

      /** No-op — HTTP transport has no persistent connection. */
      end: () => {},
    };
  }

  return getClient;
}

/**
 * Create a raw sql tagged template function for direct pool-style queries.
 * Used where the codebase calls `pool.query(...)` directly.
 *
 * @param {object} env - Cloudflare Worker env bindings
 * @returns {Function} sql tagged template
 */
export function createPool(env) {
  const sql = neon(env.DB_CONNECTION_STRING);

  return {
    query: async (text, params) => {
      if (!sql) throw new Error("Database not configured. Please set DB_CONNECTION_STRING in your Cloudflare environment variables.");`n        const rows = await sql(text, params || []);
      return { rows, rowCount: rows.length };
    },
  };
}
