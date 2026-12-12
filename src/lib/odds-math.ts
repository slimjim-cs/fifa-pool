import { env } from './env'
import type { ApiBookmaker } from './odds-api'
import { sameTeam } from './teams'

export type Outcome = 'H' | 'D' | 'A'
export type PickType = Outcome | 'HD' | 'AD'

export interface MatchOdds {
  home: number
  draw: number
  away: number
}

export const round2 = (n: number) => Math.round(n * 100) / 100

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/**
 * Consensus 1X2 odds for one match: the preferred bookmaker if it priced the
 * match, otherwise the median of every bookmaker's price for each outcome.
 */
export function consensusH2h(
  bookmakers: ApiBookmaker[],
  home: string,
  away: string,
  preferred = env('ODDS_BOOKMAKER'),
): (MatchOdds & { books: number }) | null {
  const rows: MatchOdds[] = []
  let preferredRow: MatchOdds | null = null
  for (const b of bookmakers) {
    const market = b.markets.find((m) => m.key === 'h2h')
    if (!market) continue
    const price = (pred: (name: string) => boolean) => market.outcomes.find((o) => pred(o.name))?.price
    const h = price((n) => sameTeam(n, home))
    const a = price((n) => sameTeam(n, away))
    const d = price((n) => n.toLowerCase() === 'draw')
    if (!h || !a || !d || h <= 1 || a <= 1 || d <= 1) continue
    const row = { home: h, draw: d, away: a }
    rows.push(row)
    if (preferred && b.key === preferred) preferredRow = row
  }
  if (rows.length === 0) return null
  if (preferredRow) return { ...roundOdds(preferredRow), books: 1 }
  return {
    home: round2(median(rows.map((r) => r.home))),
    draw: round2(median(rows.map((r) => r.draw))),
    away: round2(median(rows.map((r) => r.away))),
    books: rows.length,
  }
}

function roundOdds(o: MatchOdds): MatchOdds {
  return { home: round2(o.home), draw: round2(o.draw), away: round2(o.away) }
}

/** Median outright (tournament winner) price per team across bookmakers. */
export function consensusOutright(bookmakers: ApiBookmaker[]): Map<string, number> {
  const prices = new Map<string, number[]>()
  for (const b of bookmakers) {
    for (const m of b.markets) {
      if (m.key !== 'outrights') continue
      for (const o of m.outcomes) {
        if (!(o.price > 1)) continue
        if (!prices.has(o.name)) prices.set(o.name, [])
        prices.get(o.name)!.push(o.price)
      }
    }
  }
  return new Map([...prices].map(([team, p]) => [team, round2(median(p))]))
}

/** Decimal odds for a double-chance pick (e.g. home or draw) built from 1X2 odds. */
export function doubleChance(a: number, b: number): number {
  return round2(1 / (1 / a + 1 / b))
}

export function pickOdds(odds: MatchOdds, pick: PickType): number {
  switch (pick) {
    case 'H': return odds.home
    case 'D': return odds.draw
    case 'A': return odds.away
    case 'HD': return doubleChance(odds.home, odds.draw)
    case 'AD': return doubleChance(odds.away, odds.draw)
  }
}

export function pickWins(pick: PickType, result: Outcome): boolean {
  return pick === result || (pick === 'HD' && result !== 'A') || (pick === 'AD' && result !== 'H')
}

/** Bookmaker margin removed: probabilities that sum to 1. */
export function impliedProbs(odds: MatchOdds): { H: number; D: number; A: number } {
  const h = 1 / odds.home, d = 1 / odds.draw, a = 1 / odds.away
  const t = h + d + a
  return { H: h / t, D: d / t, A: a / t }
}

export function favourite(odds: MatchOdds): Outcome {
  if (odds.home <= odds.away && odds.home <= odds.draw) return 'H'
  if (odds.away <= odds.draw) return 'A'
  return 'D'
}

export function underdog(odds: MatchOdds): Outcome {
  return odds.home > odds.away ? 'H' : 'A'
}

export function resultFromScore(home: number, away: number): Outcome {
  return home > away ? 'H' : home < away ? 'A' : 'D'
}
