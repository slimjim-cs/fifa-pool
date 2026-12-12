import { beforeEach, describe, expect, it } from 'vitest'
import { saveAllocations, savePick, setExtraTeams } from '../src/lib/actions-core'
import { createPgliteDb, type Db } from '../src/lib/db'
import { runTick } from '../src/lib/engine/tick'
import { groupStandings } from '../src/lib/standings'
import type { Fixture, Stage, Tournament } from '../src/lib/types'
import { BYES, FakeUcl } from './fake-ucl'

const HOUR = 3_600_000

async function setup(db: Db) {
  const add = (name: string, bot: string | null = null) =>
    db.query<{ id: number }>(`insert into participants (name, bot_strategy) values ($1, $2) returning id`, [name, bot]).then((r) => r[0].id)
  return {
    alice: await add('Alice'),
    bob: await add('Bob'), // never does anything
    fav: await add('All Favourites', 'favorites'),
    dog: await add('All Underdogs', 'underdogs'),
    draws: await add('All Draws', 'draws'),
  }
}

/** Plays the 2026-27 knockouts from New Year to after the final, ticking every 90 minutes. */
async function simulate(db: Db, world: FakeUcl, ids: Awaited<ReturnType<typeof setup>>, opts: { enterByes: boolean }) {
  let byesEntered = false
  for (let t = Date.parse('2027-01-01T00:00:00Z'); t <= Date.parse('2027-06-08T00:00:00Z'); t += 90 * 60_000) {
    const now = new Date(t)
    world.now = now
    await runTick({ db, api: world, now })

    // The admin ticks the 8 teams with byes once the league phase is over.
    if (opts.enterByes && !byesEntered && t >= Date.parse('2027-02-01T00:00:00Z')) {
      const [tour] = await db.query<Tournament>(`select * from tournaments`)
      await setExtraTeams(db, tour.id, BYES)
      byesEntered = true
    }

    const open = await db.query<Fixture>(
      `select f.* from fixtures f join stages s on s.tournament_id = f.tournament_id and s.seq = f.stage_seq
       where s.has_picks and not f.locked and f.kickoff_at > $1 and f.kickoff_at <= $2
         and not exists (select 1 from picks p where p.fixture_id = f.id and p.participant_id = $3)`,
      [now, new Date(t + 3 * HOUR), ids.alice],
    )
    for (const f of open) await savePick(db, ids.alice, f.id, 'A', now)

    for (const w of await db.query<Stage>(`select * from stages where window_status = 'open'`)) {
      const mine = await db.query(`select 1 from allocations where participant_id = $1 and stage_seq = $2`, [ids.alice, w.seq])
      if (mine.length) continue
      const [longest] = await db.query<{ team: string }>(
        `select team from window_odds where tournament_id = $1 and stage_seq = $2 order by decimal_odds desc limit 1`,
        [w.tournament_id, w.seq],
      )
      await saveAllocations(db, ids.alice, w.tournament_id, w.seq, [{ team: longest.team, tokens: 32 }], now)
    }
  }
}

describe('Champions League knockouts', () => {
  let db: Db
  beforeEach(async () => {
    db = await createPgliteDb()
  })

  async function run(opts: { enterByes: boolean; finalLevel?: boolean }) {
    const world = new FakeUcl({ finalLevel: opts.finalLevel })
    const ids = await setup(db)
    await simulate(db, world, ids, opts)
    const [t] = await db.query<Tournament>(`select * from tournaments`)
    const stages = await db.query<Stage>(`select * from stages order by seq`)
    const fixtures = await db.query<Fixture>(`select * from fixtures order by kickoff_at`)
    return { world, ids, t, stages, fixtures }
  }

  it('runs two-legged ties, byes and every champion window to the final', async () => {
    const { world, ids, t, stages, fixtures } = await run({ enterByes: true })

    // Created from the calendar entry; league-phase matches ignored but their teams remembered.
    expect(t.name).toBe('UEFA Champions League 2026-27')
    expect(t.format).toBe('ucl_knockout')
    expect(t.starts_after?.toISOString()).toBe('2027-02-16T00:00:00.000Z')
    expect(t.known_teams).toHaveLength(36)
    expect(fixtures.every((f) => f.kickoff_at >= t.starts_after!)).toBe(true)

    // 16 + 16 + 8 + 4 legs + the final, all settled; one winner per tie, on the deciding leg.
    expect(fixtures).toHaveLength(45)
    expect(fixtures.every((f) => f.completed)).toBe(true)
    expect(stages.map((s) => fixtures.filter((f) => f.stage_seq === s.seq).length)).toEqual([16, 16, 8, 4, 1])
    expect(stages.map((s) => fixtures.filter((f) => f.stage_seq === s.seq && f.winner).length)).toEqual([8, 8, 4, 2, 1])
    for (const f of fixtures.filter((x) => x.winner && x.stage_seq < 4)) {
      expect(f.winner).toBe(world.tieWinner(stages[f.stage_seq].name, f.home_team, f.away_team))
    }
    expect(fixtures.filter((f) => f.needs_review)).toEqual([])

    // A window before every round but the final; the first includes the 8 byes.
    expect(stages.map((s) => s.window_status)).toEqual(['closed', 'closed', 'closed', 'closed', 'pending'])
    const counts = await db.query<{ stage_seq: number; n: number }>(
      `select stage_seq, count(*)::int as n from window_odds group by stage_seq order by stage_seq`,
    )
    expect(counts.map((c) => c.n)).toEqual([24, 16, 8, 4])
    const firstWindow = await db.query<{ team: string }>(`select team from window_odds where stage_seq = 0`)
    for (const team of BYES) expect(firstWindow.map((r) => r.team)).toContain(team)

    expect(t.champion).toBe(world.champion)
    expect(t.status).toBe('complete')

    // Match picks on every leg, nobody sits one out.
    const picks = await db.query<{ participant_id: number; n: number }>(`select participant_id, count(*)::int as n from picks group by participant_id`)
    for (const id of [ids.alice, ids.bob, ids.fav, ids.dog, ids.draws]) expect(picks.find((p) => p.participant_id === id)?.n).toBe(45)
    const group = await groupStandings(db, t)
    const pl = (id: number) => group.rows.find((r) => r.participant.id === id)!.pl
    expect(pl(ids.bob)).toBe(pl(ids.fav))
    expect(group.rows.find((r) => r.participant.id === ids.bob)!.auto).toBe(45)

    // Never more than the free plan's 500 credits in any month.
    const monthly = await db.query<{ m: string; used: number }>(
      `select to_char(at, 'YYYY-MM') as m, coalesce(sum(credits_used), 0)::int as used from sync_log group by 1`,
    )
    for (const m of monthly) expect(m.used).toBeLessThan(500)
  }, 600_000)

  it('skips the first window if the byes are never entered, and still runs the rest', async () => {
    const { world, t, stages } = await run({ enterByes: false })
    expect(stages[0].window_status).toBe('skipped')
    expect(stages[0].window_note).toMatch(/byes/)
    expect(stages.slice(1, 4).map((s) => s.window_status)).toEqual(['closed', 'closed', 'closed'])
    expect(t.champion).toBe(world.champion)
  }, 600_000)

  it('asks the admin when the final is level', async () => {
    const { t, fixtures } = await run({ enterByes: true, finalLevel: true })
    expect(fixtures.at(-1)!.needs_review).toMatch(/penalties/)
    expect(t.status).toBe('active')
  }, 600_000)
})
