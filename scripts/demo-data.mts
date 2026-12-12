/**
 * Local preview: fills the embedded dev database (.data/pglite) with a simulated
 * 24-team tournament that is mid-way through, so you can click around without
 * Supabase or an Odds API key.
 *
 *   npm run demo        (then npm run dev; sign in as Alice, PIN 1234; admin password "admin")
 *
 * Delete the .data folder to start over.
 */
import fs from 'node:fs'
import path from 'node:path'
import { saveAllocations, savePick } from '../src/lib/actions-core'
import { createPgliteDb } from '../src/lib/db'
import { runTick } from '../src/lib/engine/tick'
import { hashPinForScripts } from './pin'
import { FakeWorld } from '../tests/fake-world'

const HOUR = 3_600_000
const dir = path.join(process.cwd(), '.data', 'pglite')
if (fs.existsSync(dir)) {
  console.error('.data/pglite already exists. Delete the .data folder first.')
  process.exit(1)
}

// Start the fake tournament 20 days ago, so "now" lands in the knockouts.
const days = Number(process.argv[2] ?? 20)
const start = new Date(Date.now() - days * 24 * HOUR)
start.setUTCHours(0, 0, 0, 0)
const world = new FakeWorld({ start, withOutrights: false })

const db = await createPgliteDb(dir)
const add = async (name: string, bot: string | null = null) =>
  (await db.query<{ id: number }>(`insert into participants (name, bot_strategy, pin_hash) values ($1, $2, $3) returning id`, [
    name, bot, bot ? null : hashPinForScripts('1234'),
  ]))[0].id
const humans = [await add('Alice'), await add('Ben'), await add('Chloe'), await add('Dev')]
await add('All Favourites', 'favorites')
await add('All Underdogs', 'underdogs')
await add('All Draws', 'draws')

let seed = 7
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
const PICKS = ['H', 'D', 'A', 'HD', 'AD']
const now = Date.now()
for (let t = start.getTime() - 10 * 24 * HOUR; t <= now; t += HOUR) {
  const at = new Date(t)
  world.now = at
  await runTick({ db, api: world, now: at })
  const open = await db.query<{ id: number; kickoff_at: Date }>(
    `select f.id, f.kickoff_at from fixtures f join stages s on s.tournament_id = f.tournament_id and s.seq = f.stage_seq
     where s.kind = 'group' and not f.locked and f.kickoff_at > $1 and f.kickoff_at <= $2`,
    [at, new Date(t + 3 * HOUR)],
  )
  for (const f of open) {
    for (const [i, h] of humans.entries()) {
      if (i === 3 && rand() < 0.4) continue // Dev forgets sometimes
      if (f.kickoff_at.getTime() > now - HOUR && i === 0) continue // leave Alice's next picks for you
      await savePick(db, h, f.id, PICKS[Math.floor(rand() * 5)], at).catch(() => {})
    }
  }
  const windows = await db.query<{ tournament_id: number; seq: number }>(`select * from stages where window_status = 'open'`)
  for (const w of windows) {
    const teams = await db.query<{ team: string }>(`select team from window_odds where tournament_id = $1 and stage_seq = $2 order by decimal_odds`, [w.tournament_id, w.seq])
    for (const [i, h] of humans.entries()) {
      if (i === 0 && t > now - 24 * HOUR) continue
      const had = await db.query(`select 1 from allocations where participant_id = $1 and stage_seq = $2`, [h, w.seq])
      if (had.length || rand() < 0.7) continue
      const a = teams[Math.floor(rand() * Math.min(5, teams.length))].team
      const b = teams[Math.floor(rand() * teams.length)].team
      await saveAllocations(db, h, w.tournament_id, w.seq, a === b ? [{ team: a, tokens: 32 }] : [{ team: a, tokens: 20 }, { team: b, tokens: 12 }], at).catch(() => {})
    }
  }
}
const [t] = await db.query(`select name from tournaments`)
const stages = await db.query(`select name, window_status from stages order by seq`)
console.log(`Demo ready: ${t.name}`, stages.map((s: any) => `${s.name}=${s.window_status}`).join(', '))
console.log(`Odds API credits the simulation used: ${world.used}`)
process.exit(0)
