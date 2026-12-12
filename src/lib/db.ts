import fs from 'node:fs'
import path from 'node:path'
import { env } from './env'

/**
 * Minimal database interface: parameterised SQL ($1, $2, ...) plus transactions.
 * Backed by node-postgres when DATABASE_URL is set (Supabase in production),
 * otherwise by PGlite (embedded Postgres) for local dev and tests.
 */
export interface Db {
  query<T = any>(text: string, params?: unknown[]): Promise<T[]>
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>
}

const SCHEMA_PATH = path.join(process.cwd(), 'db', 'schema.sql')

export function readSchema(): string {
  return fs.readFileSync(SCHEMA_PATH, 'utf8')
}

const NUMERIC = 1700
const INT8 = 20

async function createPgDb(url: string): Promise<Db> {
  const pg = (await import('pg')).default
  pg.types.setTypeParser(NUMERIC, parseFloat)
  pg.types.setTypeParser(INT8, (v: string) => Number(v))
  const local = /localhost|127\.0\.0\.1/.test(url)
  const pool = new pg.Pool({
    connectionString: url,
    max: 3,
    ssl: local ? undefined : { rejectUnauthorized: false },
  })
  const wrap = (q: { query: (t: string, p?: unknown[]) => Promise<{ rows: any[] }> }): Db => ({
    query: async (text, params) => (await q.query(text, params)).rows,
    tx: async () => {
      throw new Error('Nested transactions are not supported')
    },
  })
  return {
    query: async (text, params) => (await pool.query(text, params as any[])).rows,
    tx: async (fn) => {
      const client = await pool.connect()
      try {
        await client.query('begin')
        const result = await fn(wrap(client))
        await client.query('commit')
        return result
      } catch (err) {
        await client.query('rollback')
        throw err
      } finally {
        client.release()
      }
    },
  }
}

/** PGlite-backed Db. `dataDir` undefined = in-memory (tests). Schema is applied automatically. */
export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite, types } = await import('@electric-sql/pglite')
  const parsers = { [types.NUMERIC]: parseFloat, [types.INT8]: (v: string) => Number(v) }
  if (dataDir) fs.mkdirSync(path.dirname(dataDir), { recursive: true })
  const pg = dataDir ? new PGlite(dataDir, { parsers }) : new PGlite({ parsers })
  await pg.exec(readSchema())
  let chain: Promise<unknown> = Promise.resolve()
  // PGlite is a single connection: serialise transactions so they don't interleave.
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn)
    chain = next.catch(() => undefined)
    return next
  }
  return {
    query: async (text, params) => (await pg.query(text, params as any[])).rows as any[],
    tx: (fn) =>
      serial(() =>
        pg.transaction(async (t) =>
          fn({
            query: async (text, params) => (await t.query(text, params as any[])).rows as any[],
            tx: async () => {
              throw new Error('Nested transactions are not supported')
            },
          }),
        ),
      ),
  }
}

const globalForDb = globalThis as unknown as { __poolDb?: Promise<Db> }

/** Shared app database (one per server process). */
export function getDb(): Promise<Db> {
  if (!globalForDb.__poolDb) {
    const url = env('DATABASE_URL')
    globalForDb.__poolDb = url
      ? createPgDb(url)
      : createPgliteDb(path.join(process.cwd(), '.data', 'pglite'))
  }
  return globalForDb.__poolDb
}
