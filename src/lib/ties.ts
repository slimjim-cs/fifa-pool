import { impliedProbs } from './odds-math'
import { normalizeTeam, sameTeam } from './teams'
import { type Fixture, fixtureOdds } from './types'

/**
 * Two-legged knockout ties (club competitions). Each leg is its own fixture (and
 * its own match pick); the tie is decided on aggregate. The team that goes
 * through is stored as `winner` on the deciding (last) leg only, so "fixtures
 * with a winner" still counts decided ties, one per tie, in every stage.
 */
export interface Tie {
  teams: [string, string] // as spelled in the first leg: [home, away]
  legs: Fixture[] // in kickoff order
}

/** Group a stage's fixtures into ties by their (unordered) pair of teams. */
export function tiesOf(fixtures: Fixture[]): Tie[] {
  const byKey = new Map<string, Tie>()
  for (const f of [...fixtures].sort((a, b) => a.kickoff_at.getTime() - b.kickoff_at.getTime() || a.id - b.id)) {
    const key = [normalizeTeam(f.home_team), normalizeTeam(f.away_team)].sort().join('|')
    const tie = byKey.get(key)
    if (tie) tie.legs.push(f)
    else byKey.set(key, { teams: [f.home_team, f.away_team], legs: [f] })
  }
  return [...byKey.values()]
}

/** Goals for each side of the tie over the completed legs. */
export function aggregate(tie: Tie): [number, number] {
  let a = 0
  let b = 0
  for (const leg of tie.legs) {
    if (!leg.completed || leg.home_score === null || leg.away_score === null) continue
    if (sameTeam(leg.home_team, tie.teams[0])) {
      a += leg.home_score
      b += leg.away_score
    } else {
      a += leg.away_score
      b += leg.home_score
    }
  }
  return [a, b]
}

/**
 * 'pending' until every leg is played; then the aggregate leader, or 'level'
 * (extra time / penalties decided it and the score feed can't tell us who won).
 */
export function aggregateOutcome(tie: Tie, legs: number): { status: 'pending' } | { status: 'level' } | { status: 'won'; winner: string } {
  if (tie.legs.length < legs || tie.legs.some((l) => !l.completed || l.home_score === null)) return { status: 'pending' }
  const [a, b] = aggregate(tie)
  if (a === b) return { status: 'level' }
  return { status: 'won', winner: a > b ? tie.teams[0] : tie.teams[1] }
}

/** The leg that decides the tie (carries `winner`). */
export function decidingLeg(tie: Tie, legs: number): Fixture | null {
  return tie.legs.length >= legs ? tie.legs[legs - 1] : null
}

/**
 * Chance that tie.teams[0] goes through, from the legs' 1X2 odds (a draw counts
 * half). Two legs are more decisive than one, so the per-leg edge is sharpened.
 * null if no leg is priced.
 */
export function tieProbability(tie: Tie, legs: number): number | null {
  const shares: number[] = []
  for (const leg of tie.legs) {
    const odds = fixtureOdds(leg)
    if (!odds) continue
    const p = impliedProbs(odds)
    shares.push(sameTeam(leg.home_team, tie.teams[0]) ? p.H + p.D / 2 : p.A + p.D / 2)
  }
  if (shares.length === 0) return null
  const avg = Math.min(0.97, Math.max(0.03, shares.reduce((s, x) => s + x, 0) / shares.length))
  if (legs < 2) return avg
  const logit = Math.log(avg / (1 - avg)) * 1.4
  return 1 / (1 + Math.exp(-logit))
}
