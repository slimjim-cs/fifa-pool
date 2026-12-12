import type { Db } from './db'
import { pickOdds, pickWins, type PickType } from './odds-math'
import { getFixtures, getStages } from './tournaments'
import { type Allocation, type Fixture, type Participant, type Pick, type Tournament, type WindowOdds, fixtureOdds } from './types'

/** Profit for one pick on a settled fixture. null = not settled yet. */
export function pickProfit(f: Fixture, p: Pick, stake: number): number | null {
  if (!f.completed || !f.result) return null
  const odds = fixtureOdds(f)
  if (!odds) return 0 // void: no odds were ever available
  if (p.pick === null) return -stake // missed, policy 'loss'
  return pickWins(p.pick, f.result) ? Math.round(stake * (pickOdds(odds, p.pick) - 1) * 100) / 100 : -stake
}

export interface GroupRow {
  participant: Participant
  pl: number
  settled: number
  won: number
  manual: number
  auto: number
}

export interface GroupStandings {
  rows: GroupRow[]
  series: { label: string; values: Record<number, number> }[]
  maxPossible: number
}

export async function groupStandings(db: Db, t: Tournament): Promise<GroupStandings> {
  const stages = await getStages(db, t.id)
  const groupSeqs = new Set(stages.filter((s) => s.kind === 'group').map((s) => s.seq))
  const fixtures = (await getFixtures(db, t.id)).filter((f) => groupSeqs.has(f.stage_seq) && f.locked)
  const picks = await db.query<Pick>(
    `select p.* from picks p join fixtures f on f.id = p.fixture_id where f.tournament_id = $1 and f.locked`,
    [t.id],
  )
  const participants = await db.query<Participant>(`select * from participants where active order by name`)
  const byFixture = new Map<number, Pick[]>()
  for (const p of picks) {
    if (!byFixture.has(p.fixture_id)) byFixture.set(p.fixture_id, [])
    byFixture.get(p.fixture_id)!.push(p)
  }
  const rows = new Map<number, GroupRow>(participants.map((p) => [p.id, { participant: p, pl: 0, settled: 0, won: 0, manual: 0, auto: 0 }]))
  const series: GroupStandings['series'] = [{ label: 'Start', values: Object.fromEntries(participants.map((p) => [p.id, 0])) }]
  let maxPossible = 0

  for (const f of fixtures) {
    for (const p of byFixture.get(f.id) ?? []) {
      const row = rows.get(p.participant_id)
      if (!row) continue
      if (p.source === 'manual') row.manual++
      else if (p.source === 'auto' || p.source === 'missed') row.auto++
      const profit = pickProfit(f, p, t.stake)
      if (profit === null) continue
      row.pl += profit
      row.settled++
      if (profit > 0) row.won++
    }
    const odds = fixtureOdds(f)
    if (f.completed && f.result && odds) {
      const best = (['H', 'D', 'A'] as PickType[]).filter((x) => pickWins(x, f.result!))[0]
      maxPossible += t.stake * (pickOdds(odds, best) - 1)
      series.push({
        label: `${f.home_team} v ${f.away_team}`,
        values: Object.fromEntries([...rows.values()].map((r) => [r.participant.id, Math.round(r.pl * 100) / 100])),
      })
    }
  }
  return {
    rows: [...rows.values()].map((r) => ({ ...r, pl: Math.round(r.pl * 100) / 100 })).sort((a, b) => b.pl - a.pl),
    series,
    maxPossible: Math.round(maxPossible * 100) / 100,
  }
}

export interface KnockoutRow {
  participant: Participant
  points: number | null // final, once there's a champion
  maxPossible: number
  expected: number
  holdings: { team: string; tokens: number; payout: number; alive: boolean }[]
}

/** Teams still in the tournament, based on the latest opened window and later results. */
export function aliveTeams(fixtures: Fixture[], stageKinds: Map<number, string>, latestWindowSeq: number | null, windowTeams: string[]) {
  if (latestWindowSeq === null) return new Set<string>()
  const alive = new Set(windowTeams)
  for (const f of fixtures) {
    if (f.stage_seq < latestWindowSeq || !f.completed || !f.winner) continue
    if (stageKinds.get(f.stage_seq) !== 'knockout') continue
    alive.delete(f.winner === f.home_team ? f.away_team : f.home_team)
  }
  return alive
}

export async function knockoutStandings(db: Db, t: Tournament, viewerId: number | null = null) {
  const stages = await getStages(db, t.id)
  const fixtures = await getFixtures(db, t.id)
  const openSeqs = new Set(stages.filter((s) => s.window_status === 'open').map((s) => s.seq))
  // Other players' tokens in a window that's still open stay hidden until it closes.
  const allocations = (await db.query<Allocation>(`select * from allocations where tournament_id = $1`, [t.id])).filter(
    (a) => !openSeqs.has(a.stage_seq) || a.participant_id === viewerId,
  )
  const odds = await db.query<WindowOdds>(`select * from window_odds where tournament_id = $1`, [t.id])
  const participants = await db.query<Participant>(`select * from participants where active order by name`)

  const opened = stages.filter((s) => s.has_window && (s.window_status === 'open' || s.window_status === 'closed'))
  const latest = opened.length ? opened[opened.length - 1] : null
  const latestOdds = latest ? odds.filter((o) => o.stage_seq === latest.seq) : []
  const kinds = new Map(stages.map((s) => [s.seq, s.kind]))
  const alive = t.champion ? new Set([t.champion]) : aliveTeams(fixtures, kinds, latest?.seq ?? null, latestOdds.map((o) => o.team))

  // Champion probability for expected value: latest window's odds, renormalised over teams still alive.
  const implied = latestOdds.filter((o) => alive.has(o.team)).map((o) => [o.team, 1 / o.decimal_odds] as const)
  const total = implied.reduce((s, [, p]) => s + p, 0)
  const prob = new Map(implied.map(([team, p]) => [team, total ? p / total : 0]))

  const oddsOf = new Map(odds.map((o) => [`${o.stage_seq}|${o.team}`, o.decimal_odds]))
  const rows: KnockoutRow[] = participants.map((p) => {
    const byTeam = new Map<string, { tokens: number; payout: number }>()
    for (const a of allocations.filter((x) => x.participant_id === p.id)) {
      const h = byTeam.get(a.team) ?? { tokens: 0, payout: 0 }
      h.tokens += a.tokens
      h.payout += a.tokens * (oddsOf.get(`${a.stage_seq}|${a.team}`) ?? 0)
      byTeam.set(a.team, h)
    }
    const holdings = [...byTeam].map(([team, h]) => ({ team, tokens: h.tokens, payout: Math.round(h.payout * 100) / 100, alive: alive.has(team) }))
    holdings.sort((a, b) => Number(b.alive) - Number(a.alive) || b.payout - a.payout)
    const live = holdings.filter((h) => h.alive)
    return {
      participant: p,
      points: t.champion ? (byTeam.get(t.champion)?.payout ?? 0) : null,
      maxPossible: Math.max(0, ...live.map((h) => h.payout)),
      expected: Math.round(live.reduce((s, h) => s + h.payout * (prob.get(h.team) ?? 0), 0) * 100) / 100,
      holdings,
    }
  })
  rows.sort((a, b) => (b.points ?? b.expected) - (a.points ?? a.expected) || b.maxPossible - a.maxPossible)
  return { rows, stages, alive, latest }
}
