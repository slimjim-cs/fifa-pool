import { impliedProbs, type MatchOdds, type Outcome } from './odds-math'

/**
 * Estimates each team's chance of winning the tournament from match odds alone.
 * Used when The Odds API has no outright (winner) market for a competition,
 * or to fill in teams the outright market doesn't list.
 *
 * 1. Fit a strength rating per team from every priced match in the tournament:
 *    logit(P(home wins) + P(draw)/2) ≈ rating_home - rating_away.
 * 2. Monte-Carlo the rest of the tournament: remaining group games from their
 *    1X2 odds, then knockout rounds. Known pairings are used as-is; later rounds
 *    are paired at random (the bracket isn't available from the API), which is
 *    an approximation but a fair one for everybody.
 */

export interface RatedMatch {
  home: string
  away: string
  odds: MatchOdds
}

export interface GroupMatch {
  home: string
  away: string
  odds: MatchOdds | null
  result: Outcome | null // set once played
}

export type ModelInput =
  | { kind: 'groups'; ratingMatches: RatedMatch[]; groupMatches: GroupMatch[]; qualifiers: number; sims?: number; seed?: number }
  | {
      kind: 'knockout'
      ratingMatches: RatedMatch[]
      teams: string[]
      /**
       * First-round pairings if known, with their odds when priced, or p = chance the
       * home side goes through (two-legged ties). Teams in no pairing have a bye.
       */
      pairings?: Pairing[]
      sims?: number
      seed?: number
    }

export interface Pairing {
  home: string
  away: string
  odds: MatchOdds | null
  p?: number | null
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))
const logit = (p: number) => Math.log(p / (1 - p))
const DRAW_RATE = 0.26

export function fitRatings(matches: RatedMatch[], lambda = 0.3, iterations = 200): Map<string, number> {
  const r = new Map<string, number>()
  const games = new Map<string, { opp: string; target: number }[]>()
  for (const m of matches) {
    const p = impliedProbs(m.odds)
    const e = Math.min(0.97, Math.max(0.03, p.H + p.D / 2))
    const t = logit(e)
    for (const [team, opp, target] of [[m.home, m.away, t], [m.away, m.home, -t]] as const) {
      r.set(team, 0)
      if (!games.has(team)) games.set(team, [])
      games.get(team)!.push({ opp, target })
    }
  }
  // Gauss-Seidel on the ridge-regularised least-squares problem.
  for (let it = 0; it < iterations; it++) {
    for (const [team, gs] of games) {
      let sum = 0
      for (const g of gs) sum += (r.get(g.opp) ?? 0) + g.target
      r.set(team, sum / (gs.length + lambda))
    }
  }
  return r
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle<T>(arr: T[], rand: () => number): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/** Connected components of the group-stage fixture graph = the groups. */
export function inferGroups(matches: { home: string; away: string }[]): string[][] {
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    if (!parent.has(x)) parent.set(x, x)
    const p = parent.get(x)!
    if (p === x) return x
    const root = find(p)
    parent.set(x, root)
    return root
  }
  for (const m of matches) parent.set(find(m.home), find(m.away))
  const groups = new Map<string, string[]>()
  for (const t of parent.keys()) {
    const root = find(t)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root)!.push(t)
  }
  return [...groups.values()].map((g) => g.sort())
}

export function championProbabilities(input: ModelInput): Map<string, number> {
  const ratings = fitRatings(input.ratingMatches)
  const rating = (t: string) => ratings.get(t) ?? 0
  const sims = input.sims ?? 20000
  const rand = mulberry32(input.seed ?? 12345)
  const wins = new Map<string, number>()

  const advance = (a: string, b: string, odds?: MatchOdds | null, p?: number | null): string => {
    let pA: number
    if (p != null) {
      pA = p
    } else if (odds) {
      const p = impliedProbs(odds)
      pA = p.H + p.D / 2
    } else {
      pA = sigmoid(rating(a) - rating(b))
    }
    return rand() < pA ? a : b
  }

  const playKnockout = (teams: string[], pairings?: Pairing[]) => {
    let alive: string[]
    if (pairings && pairings.length > 0) {
      const paired = new Set(pairings.flatMap((p) => [p.home, p.away]))
      alive = [...pairings.map((p) => advance(p.home, p.away, p.odds, p.p)), ...teams.filter((t) => !paired.has(t))]
    } else {
      alive = teams
    }
    while (alive.length > 1) {
      const order = shuffle(alive, rand)
      const next: string[] = []
      for (let i = 0; i < order.length; i += 2) {
        next.push(i + 1 < order.length ? advance(order[i], order[i + 1]) : order[i])
      }
      alive = next
    }
    return alive[0]
  }

  if (input.kind === 'groups') {
    const groups = inferGroups(input.groupMatches)
    const groupOf = new Map<string, number>()
    groups.forEach((g, i) => g.forEach((t) => groupOf.set(t, i)))
    for (let s = 0; s < sims; s++) {
      const pts = new Map<string, number>()
      for (const t of groupOf.keys()) pts.set(t, rand() * 0.5) // random tie-break (goal difference unknown)
      for (const m of input.groupMatches) {
        let res = m.result
        if (!res) {
          let pH: number, pD: number
          if (m.odds) {
            const p = impliedProbs(m.odds)
            pH = p.H
            pD = p.D
          } else {
            const e = sigmoid(rating(m.home) - rating(m.away))
            pD = DRAW_RATE
            pH = Math.max(0, e - pD / 2)
          }
          const x = rand()
          res = x < pH ? 'H' : x < pH + pD ? 'D' : 'A'
        }
        if (res === 'H') pts.set(m.home, pts.get(m.home)! + 3)
        else if (res === 'A') pts.set(m.away, pts.get(m.away)! + 3)
        else {
          pts.set(m.home, pts.get(m.home)! + 1)
          pts.set(m.away, pts.get(m.away)! + 1)
        }
      }
      // Rank within each group, then take by finishing position (1sts, 2nds, best 3rds...).
      const ranked = groups.map((g) => [...g].sort((a, b) => pts.get(b)! - pts.get(a)!))
      const byPosition: string[] = []
      const maxSize = Math.max(...ranked.map((g) => g.length))
      for (let pos = 0; pos < maxSize; pos++) {
        const tier = ranked.map((g) => g[pos]).filter(Boolean)
        tier.sort((a, b) => pts.get(b)! - pts.get(a)!)
        byPosition.push(...tier)
      }
      const champ = playKnockout(byPosition.slice(0, input.qualifiers))
      wins.set(champ, (wins.get(champ) ?? 0) + 1)
    }
    for (const t of groupOf.keys()) if (!wins.has(t)) wins.set(t, 0)
  } else {
    for (let s = 0; s < sims; s++) {
      const champ = playKnockout(input.teams, input.pairings)
      wins.set(champ, (wins.get(champ) ?? 0) + 1)
    }
    for (const t of input.teams) if (!wins.has(t)) wins.set(t, 0)
  }

  return new Map([...wins].map(([t, w]) => [t, w / sims]))
}

/** Fair decimal odds from a probability, capped so long shots stay sensible. */
export function probabilityToOdds(p: number, cap = 1000): number {
  if (p <= 1 / cap) return cap
  return Math.max(1.01, Math.round((1 / p) * 100) / 100)
}
