import type { ApiEvent, ApiOddsEvent, ApiScore, ApiSport, CreditInfo, OddsApi } from '../src/lib/odds-api'

/**
 * A fake Odds API that plays out a whole 24-team tournament (6 groups -> R16 ->
 * QF -> SF -> Final) against a simulated clock. Response shapes match the real
 * API, including scores as [{ name, score }].
 */

const TEAMS = [
  'Spain', 'France', 'England', 'Germany', 'Portugal', 'Netherlands', 'Italy', 'Belgium',
  'Croatia', 'Denmark', 'Switzerland', 'Austria', 'Turkey', 'Serbia', 'Ukraine', 'Poland',
  'Czechia', 'Hungary', 'Scotland', 'Slovakia', 'Slovenia', 'Romania', 'Albania', 'Georgia',
]

const HOUR = 3_600_000
const DAY = 24 * HOUR
export const SPORT = 'soccer_uefa_european_championship'
export const OUTRIGHT = 'soccer_uefa_european_championship_winner'

interface WorldMatch {
  id: string
  stage: string
  home: string
  away: string
  kickoff: number
  knownAt: number // when the API starts listing it
  homeScore: number
  awayScore: number
  winner: string // advancing team (knockout) / winner or '' for a draw (group)
}

export interface WorldOptions {
  start: Date
  withOutrights?: boolean
  /** Hours after both teams are decided before the API lists a knockout fixture. */
  listDelayHours?: number
  /** Simulate the scores feed failing from this time on. */
  scoresDownFrom?: Date
  /** Make the final finish level (decided on penalties). */
  finalLevel?: boolean
}

export class FakeWorld implements OddsApi {
  now = new Date(0)
  readonly matches: WorldMatch[] = []
  readonly strength = new Map<string, number>()
  used = 0
  calls: Record<string, number> = {}
  champion = ''
  private credits: CreditInfo = { used: null, remaining: null }

  constructor(private opts: WorldOptions) {
    TEAMS.forEach((t, i) => this.strength.set(t, 3 - i * 0.12 + ((i * 7) % 5) * 0.05))
    this.build()
  }

  private s(t: string) {
    return this.strength.get(t)!
  }

  private build() {
    const start = this.opts.start.getTime()
    const listDelay = (this.opts.listDelayHours ?? 6) * HOUR
    // Snake-seed the groups so they're balanced.
    const groups: string[][] = [[], [], [], [], [], []]
    TEAMS.forEach((t, i) => groups[Math.floor(i / 6) % 2 === 0 ? i % 6 : 5 - (i % 6)].push(t))
    const rounds = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]]
    let slot = 0
    const listedFrom = start - 30 * DAY
    for (let md = 0; md < 3; md++) {
      for (let g = 0; g < 6; g++) {
        for (const [a, b] of rounds[md]) {
          const day = Math.floor(slot / 3)
          const kickoff = start + day * DAY + (13 + (slot % 3) * 3) * HOUR
          slot++
          const home = groups[g][a], away = groups[g][b]
          const diff = this.s(home) - this.s(away)
          const [hs, as] = Math.abs(diff) < 0.25 ? [1, 1] : diff > 0 ? [2, 0] : [0, 2]
          this.matches.push({ id: `g${g}${md}${a}${b}`, stage: 'group', home, away, kickoff, knownAt: listedFrom, homeScore: hs, awayScore: as, winner: hs > as ? home : as > hs ? away : '' })
        }
      }
    }
    const groupEnd = Math.max(...this.matches.map((m) => m.kickoff)) + 2 * HOUR

    // Standings -> 16 qualifiers (top two + four best thirds).
    const pts = new Map(TEAMS.map((t) => [t, 0]))
    for (const m of this.matches) {
      if (m.winner) pts.set(m.winner, pts.get(m.winner)! + 3)
      else { pts.set(m.home, pts.get(m.home)! + 1); pts.set(m.away, pts.get(m.away)! + 1) }
    }
    const rank = (a: string, b: string) => pts.get(b)! - pts.get(a)! || this.s(b) - this.s(a)
    const ranked = groups.map((g) => [...g].sort(rank))
    const qualifiers = [...ranked.map((g) => g[0]), ...ranked.map((g) => g[1]), ...ranked.map((g) => g[2]).sort(rank).slice(0, 4)]

    let alive = qualifiers.map((t) => ({ team: t, decidedAt: groupEnd }))
    const schedule: [string, number, number[]][] = [
      ['Round of 16', 3, [16, 19]],
      ['Quarter-finals', 9, [16, 19]],
      ['Semi-finals', 13, [19]],
      ['Final', 18, [19]],
    ]
    let n = 0
    for (const [stage, dayOffset, hours] of schedule) {
      const next: typeof alive = []
      const pairs = alive.length / 2
      for (let i = 0; i < pairs; i++) {
        const a = alive[i], b = alive[alive.length - 1 - i]
        const day = Math.floor(i / hours.length)
        const kickoff = groupEnd + (dayOffset + day) * DAY + hours[i % hours.length] * HOUR - 2 * HOUR
        const stronger = this.s(a.team) >= this.s(b.team) ? a.team : b.team
        const level = stage === 'Final' ? !!this.opts.finalLevel : n % 3 === 1
        n++
        const [hs, as] = level ? [1, 1] : stronger === a.team ? [1, 0] : [0, 1]
        const knownAt = Math.max(a.decidedAt, b.decidedAt) + listDelay
        this.matches.push({ id: `k${stage}${i}`, stage, home: a.team, away: b.team, kickoff, knownAt, homeScore: hs, awayScore: as, winner: stronger })
        next.push({ team: stronger, decidedAt: kickoff + 2 * HOUR })
      }
      // Keep bracket order stable: winners of (i, n-1-i) pair up next round.
      alive = next
    }
    this.champion = alive[0].team
  }

  winnerOf(home: string, away: string) {
    return this.matches.find((m) => m.home === home && m.away === away)
  }

  private charge(kind: string, cost: number) {
    this.calls[kind] = (this.calls[kind] ?? 0) + 1
    this.used += cost
    this.credits = { used: cost, remaining: 500 - this.used }
  }

  lastCredits() {
    return this.credits
  }

  private event(m: WorldMatch): ApiEvent {
    return { id: m.id, sport_key: SPORT, commence_time: new Date(m.kickoff).toISOString(), home_team: m.home, away_team: m.away }
  }

  private matchOdds(m: WorldMatch) {
    const p = 1 / (1 + Math.exp(-(this.s(m.home) - this.s(m.away)) * 1.5))
    const d = 0.26
    const price = (x: number) => Math.round((1 / (x * 1.05)) * 100) / 100
    return { home: price((1 - d) * p), draw: price(d), away: price((1 - d) * (1 - p)) }
  }

  async sports(): Promise<ApiSport[]> {
    this.charge('sports', 0)
    return [
      { key: SPORT, group: 'Soccer', title: 'UEFA Euro', description: 'UEFA European Championship', active: true, has_outrights: false },
      { key: OUTRIGHT, group: 'Soccer', title: 'Euro Winner', description: 'Euro Winner', active: !!this.opts.withOutrights, has_outrights: true },
      { key: 'soccer_epl', group: 'Soccer', title: 'EPL', description: 'EPL', active: true, has_outrights: false },
    ]
  }

  async events(sportKey: string): Promise<ApiEvent[]> {
    this.charge('events', 0)
    if (sportKey !== SPORT) return []
    const now = this.now.getTime()
    return this.matches.filter((m) => m.knownAt <= now && now < m.kickoff + 2 * HOUR).map((m) => this.event(m))
  }

  async h2h(sportKey: string): Promise<ApiOddsEvent[]> {
    this.charge('h2h', 1)
    if (sportKey !== SPORT) return []
    const now = this.now.getTime()
    return this.matches
      .filter((m) => m.knownAt <= now && now < m.kickoff)
      .map((m) => {
        const o = this.matchOdds(m)
        const book = (key: string, bump: number) => ({
          key,
          title: key,
          markets: [{ key: 'h2h', outcomes: [
            { name: m.home, price: o.home + bump },
            { name: m.away, price: o.away - bump },
            { name: 'Draw', price: o.draw },
          ] }],
        })
        return { ...this.event(m), bookmakers: [book('book_a', 0.05), book('book_b', -0.05), book('book_c', 0)] }
      })
  }

  async outrights(key: string): Promise<ApiOddsEvent[]> {
    this.charge('outrights', 1)
    if (key !== OUTRIGHT || !this.opts.withOutrights) throw new Error('Odds API 404: unknown sport')
    const now = this.now.getTime()
    const out = new Set(this.matches.filter((m) => m.stage !== 'group' && m.kickoff + 2 * HOUR <= now).map((m) => (m.winner === m.home ? m.away : m.home)))
    const teams = TEAMS.filter((t) => !out.has(t))
    const w = teams.map((t) => Math.exp(this.s(t) * 2))
    const tot = w.reduce((a, b) => a + b, 0)
    // Spell one team differently, as bookmakers sometimes do.
    const name = (t: string) => (t === 'Turkey' ? 'Türkiye' : t)
    return [{
      id: 'outright', sport_key: key, commence_time: new Date(now + 30 * DAY).toISOString(), home_team: '', away_team: '',
      bookmakers: [{ key: 'book_a', title: 'A', markets: [{ key: 'outrights', outcomes: teams.map((t, i) => ({ name: name(t), price: Math.round((tot / w[i]) * 0.9 * 100) / 100 + 1 })) }] }],
    }]
  }

  async scores(sportKey: string): Promise<ApiScore[]> {
    this.charge('scores', 2)
    if (this.opts.scoresDownFrom && this.now >= this.opts.scoresDownFrom) throw new Error('Odds API 503: scores unavailable')
    if (sportKey !== SPORT) return []
    const now = this.now.getTime()
    return this.matches
      .filter((m) => m.knownAt <= now && m.kickoff < now + 2 * DAY && now - m.kickoff < 3 * DAY)
      .map((m) => {
        const started = now >= m.kickoff
        return {
          ...this.event(m),
          completed: now >= m.kickoff + 2 * HOUR,
          scores: started ? [{ name: m.home, score: String(m.homeScore) }, { name: m.away, score: String(m.awayScore) }] : null,
        }
      })
  }
}
