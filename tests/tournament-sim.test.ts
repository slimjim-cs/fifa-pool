import { beforeEach, describe, expect, it } from 'vitest'
import { saveAllocations, savePick } from '../src/lib/actions-core'
import { createPgliteDb, type Db } from '../src/lib/db'
import { runTick } from '../src/lib/engine/tick'
import { groupStandings, knockoutStandings } from '../src/lib/standings'
import type { Fixture, Stage, Tournament } from '../src/lib/types'
import { FakeWorld, OUTRIGHT, SPORT, type WorldOptions } from './fake-world'

const HOUR = 3_600_000
const START = new Date('2028-06-09T00:00:00Z')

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

/** Run the whole tournament with a tick every `stepMinutes`. Alice plays; Bob never shows up. */
async function simulate(db: Db, world: FakeWorld, ids: Awaited<ReturnType<typeof setup>>, stepMinutes = 30) {
  const end = Math.max(...world.matches.map((m) => m.kickoff)) + 3 * 24 * HOUR
  for (let t = START.getTime() - 12 * 24 * HOUR; t <= end; t += stepMinutes * 60_000) {
    const now = new Date(t)
    world.now = now
    await runTick({ db, api: world, now })

    // Alice picks the home side on even fixtures, an hour or so before kickoff.
    const open = await db.query<Fixture>(
      `select f.* from fixtures f join stages s on s.tournament_id = f.tournament_id and s.seq = f.stage_seq
       where s.kind = 'group' and not f.locked and f.kickoff_at > $1 and f.kickoff_at <= $2
         and not exists (select 1 from picks p where p.fixture_id = f.id and p.participant_id = $3)`,
      [now, new Date(t + 2 * HOUR), ids.alice],
    )
    for (const f of open.filter((x) => x.id % 2 === 0)) await savePick(db, ids.alice, f.id, 'H', now)

    // Alice spreads her tokens over the three longest shots whenever a window is open.
    const windows = await db.query<Stage>(`select * from stages where window_status = 'open'`)
    for (const w of windows) {
      const mine = await db.query(`select 1 from allocations where participant_id = $1 and stage_seq = $2`, [ids.alice, w.seq])
      if (mine.length) continue
      const odds = await db.query<{ team: string }>(
        `select team from window_odds where tournament_id = $1 and stage_seq = $2 order by decimal_odds desc limit 3`,
        [w.tournament_id, w.seq],
      )
      await saveAllocations(db, ids.alice, w.tournament_id, w.seq, [
        { team: odds[0].team, tokens: 10 },
        { team: odds[1].team, tokens: 10 },
        { team: odds[2].team, tokens: 12 },
      ], now)
    }
  }
}

describe('full tournament simulation', () => {
  let db: Db
  beforeEach(async () => {
    db = await createPgliteDb()
  })

  async function run(opts: Partial<WorldOptions> = {}) {
    const world = new FakeWorld({ start: START, ...opts })
    const ids = await setup(db)
    await simulate(db, world, ids)
    const [t] = await db.query<Tournament>(`select * from tournaments`)
    const stages = await db.query<Stage>(`select * from stages order by seq`)
    const fixtures = await db.query<Fixture>(`select * from fixtures order by kickoff_at`)
    return { world, ids, t, stages, fixtures }
  }

  it('discovers the tournament, settles every match and opens every champion window', async () => {
    const { world, ids, t, stages, fixtures } = await run({ withOutrights: true })

    // Auto-discovered from /sports with the right format and outright market.
    expect(t.name).toBe('UEFA Euro 2028')
    expect(t.format).toBe('teams24')
    expect(t.outright_key).toBe(OUTRIGHT)
    expect(t.sport_key).toBe(SPORT)

    // Every fixture found, staged correctly and settled with the right winner.
    expect(fixtures).toHaveLength(36 + 8 + 4 + 2 + 1)
    const counts = stages.map((s) => fixtures.filter((f) => f.stage_seq === s.seq).length)
    expect(counts).toEqual([36, 8, 4, 2, 1])
    for (const f of fixtures) {
      const m = world.winnerOf(f.home_team, f.away_team)!
      expect(f.completed, `${f.home_team} v ${f.away_team}`).toBe(true)
      expect(f.home_score).toBe(m.homeScore)
      if (f.stage_seq > 0) expect(f.winner, `${f.home_team} v ${f.away_team}`).toBe(m.winner) // includes penalty wins
    }
    expect(t.status).toBe('complete')
    expect(t.champion).toBe(world.champion)

    // The 2026 bug: every window must open and close, with the right number of teams.
    expect(stages.map((s) => [s.name, s.has_window, s.window_status])).toEqual([
      ['Group stage', true, 'closed'],
      ['Round of 16', true, 'closed'],
      ['Quarter-finals', true, 'closed'],
      ['Semi-finals', true, 'closed'],
      ['Final', false, 'pending'],
    ])
    const teamsPerWindow = await db.query<{ stage_seq: number; n: number }>(
      `select stage_seq, count(*)::int as n from window_odds group by stage_seq order by stage_seq`,
    )
    expect(teamsPerWindow.map((r) => r.n)).toEqual([24, 16, 8, 4])
    // Outright market used, including the bookmaker spelling "Türkiye".
    const sources = await db.query<{ source: string }>(`select distinct source from window_odds`)
    expect(sources.map((s) => s.source)).toEqual(['outright'])

    // Windows closed before their stage kicked off.
    for (const s of stages.filter((x) => x.has_window)) {
      const first = Math.min(...fixtures.filter((f) => f.stage_seq === s.seq).map((f) => f.kickoff_at.getTime()))
      expect(s.window_opened_at!.getTime()).toBeLessThan(first)
      expect(s.window_closes_at!.getTime()).toBe(first)
    }

    // The 2026 group-stage dispute: nobody can sit out a match.
    const picks = await db.query<{ participant_id: number; n: number; manual: number }>(
      `select participant_id, count(*)::int as n, count(*) filter (where source = 'manual')::int as manual from picks group by participant_id`,
    )
    for (const p of picks) expect(p.n).toBe(36)
    expect(picks).toHaveLength(5)
    expect(picks.find((p) => p.participant_id === ids.alice)!.manual).toBe(18)

    // Bob's auto-picks are the favourite, so he scores exactly the same as the favourites bot.
    const group = await groupStandings(db, t)
    const pl = (id: number) => group.rows.find((r) => r.participant.id === id)!.pl
    expect(pl(ids.bob)).toBe(pl(ids.fav))
    expect(group.rows.find((r) => r.participant.id === ids.bob)!.auto).toBe(36)
    expect(group.series).toHaveLength(37)

    // Bob's unspent tokens went on the favourite in every window; Alice kept her own picks.
    const bobTokens = await db.query<{ stage_seq: number; tokens: number; source: string }>(
      `select stage_seq, sum(tokens)::int as tokens, min(source) as source from allocations where participant_id = $1 group by stage_seq order by stage_seq`,
      [ids.bob],
    )
    expect(bobTokens).toEqual([0, 1, 2, 3].map((s) => ({ stage_seq: s, tokens: 32, source: 'auto' })))
    const ko = await knockoutStandings(db, t)
    const favRow = ko.rows.find((r) => r.participant.id === ids.fav)!
    expect(favRow.points).toBeGreaterThan(0) // the favourite (strongest team) won
    for (const r of ko.rows) expect(r.points).not.toBeNull()

    // Credit budget: comfortably inside the free plan's 500/month even with a tick every 30 minutes.
    expect(world.used).toBeLessThan(300)
  }, 120_000)

  it('still runs every window when the scores feed is down (results entered later)', async () => {
    const groupEnd = new Date(START.getTime() + 12 * 24 * HOUR)
    const { stages, fixtures } = await run({ scoresDownFrom: groupEnd })
    // Without an outright market, odds come from the model; without scores, windows open from fixture listings.
    expect(stages.filter((s) => s.has_window).map((s) => s.window_status)).toEqual(['closed', 'closed', 'closed', 'closed'])
    const sources = await db.query<{ source: string }>(`select distinct source from window_odds`)
    expect(sources.map((s) => s.source)).toEqual(['model'])
    // Matches without results are flagged for the admin rather than silently ignored.
    const unresolved = fixtures.filter((f) => !f.completed)
    expect(unresolved.length).toBeGreaterThan(0)
    for (const f of unresolved) expect(f.needs_review ?? "null", `${f.home_team} v ${f.away_team} ${f.kickoff_at.toISOString()}`).toMatch(/enter it manually/)
  }, 120_000)

  it('flags a final decided on penalties for the admin instead of guessing', async () => {
    const { t, fixtures } = await run({ finalLevel: true })
    const final = fixtures[fixtures.length - 1]
    expect(final.completed).toBe(true)
    expect(final.winner).toBeNull()
    expect(final.needs_review).toMatch(/penalties/)
    expect(t.status).toBe('active')
  }, 120_000)
})

describe('player actions', () => {
  it('rejects picks after kickoff and over-spent tokens', async () => {
    const db = await createPgliteDb()
    const world = new FakeWorld({ start: START })
    const ids = await setup(db)
    const now = new Date(START.getTime() - 5 * 24 * HOUR)
    world.now = now
    await runTick({ db, api: world, now })
    const [f] = await db.query<Fixture>(`select * from fixtures order by kickoff_at limit 1`)
    await expect(savePick(db, ids.alice, f.id, 'H', new Date(f.kickoff_at.getTime() + 1000))).rejects.toThrow(/kicked off/)
    await savePick(db, ids.alice, f.id, 'AD', now)
    await savePick(db, ids.alice, f.id, 'D', now) // can change mind
    const [p] = await db.query(`select * from picks where participant_id = $1`, [ids.alice])
    expect(p.pick).toBe('D')

    const [w] = await db.query<Stage>(`select * from stages where window_status = 'open'`)
    expect(w.seq).toBe(0) // opening window is open before the group stage
    const [o] = await db.query<{ team: string }>(`select team from window_odds limit 1`)
    await expect(saveAllocations(db, ids.alice, w.tournament_id, 0, [{ team: o.team, tokens: 33 }], now)).rejects.toThrow(/only have 32/)
    await expect(saveAllocations(db, ids.alice, w.tournament_id, 0, [{ team: 'Brazil', tokens: 5 }], now)).rejects.toThrow(/can't be picked/)
    await saveAllocations(db, ids.alice, w.tournament_id, 0, [{ team: o.team, tokens: 20 }], now)
    await expect(saveAllocations(db, ids.alice, w.tournament_id, 0, [{ team: o.team, tokens: 5 }], new Date(START.getTime() + 13 * HOUR))).rejects.toThrow(/closed/)
  }, 60_000)
})
