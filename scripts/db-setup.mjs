/**
 * Creates/updates the database tables (db/schema.sql is idempotent).
 *   DATABASE_URL=postgres://... npm run db:setup
 * Reads DATABASE_URL from the environment or .env.local.
 */
import fs from 'node:fs'
import pg from 'pg'

let url = process.env.DATABASE_URL
if (!url && fs.existsSync('.env.local')) {
  const line = fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='))
  url = line?.slice('DATABASE_URL='.length)
}
// Forgive quotes, spaces or a copied "DATABASE_URL=" prefix (as in src/lib/env.ts).
url = url?.trim().replace(/^DATABASE_URL=/, '').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
if (!url) {
  console.error('Set DATABASE_URL (Supabase: Project Settings → Database → Connection string → Transaction pooler).')
  process.exit(1)
}
const client = new pg.Client({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: false } })
await client.connect()
await client.query(fs.readFileSync('db/schema.sql', 'utf8'))
const { rows } = await client.query(`select count(*)::int as n from participants`)
console.log(`Schema ready. ${rows[0].n} participant(s).`)
await client.end()
