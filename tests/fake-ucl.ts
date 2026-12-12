import type { ApiEvent, ApiOddsEvent, ApiScore, ApiSport, CreditInfo, OddsApi } from '../src/lib/odds-api'

/**
 * A fake Odds API for the Champions League knockout phase (2026-27 dates):
 * the last league-phase matchday (which the pool must ignore), two-legged
 * play-offs, the top 8 joining in the Round of 16, two-legged QF/SF, and a
 * one-off final. Some ties finish level on aggregate (decided on penalties,
 * which the scores feed doesn't show) and some are won on aggregate by the
 * team that lost the second leg.
 */

export const UCL = 'soccer_uefa_champs_league'

export const BYES = ['Real Madrid', 'Manchester City', 'Bayern Munich', 'Arsenal', 'Liverpool', 'Inter Milan', 'Paris Saint Germain', 'Barcelona']
const PLAYOFF = [
  'Atletico Madrid', 'Bayer Leverkusen', 'Borussia Dortmund', 'Juventus', 'AC Milan', 'Napoli', 'Benfica', 'Sporting Lisbon',
  'Porto', 'PSV Eindhoven', 'Feyenoord', 'Celtic', 'Aston Villa', 'Atalanta', 'Club Brugge', 'Monaco',
]
const OUT = ['Galatasaray', 'Shakhtar Donetsk', 'Red Star Belgrade', 'Dinamo Zagreb', 'Salzburg', 'Young Boys', 'Sparta Prague', 'Slavia Prague', 'Bodo/Glimt', 'Copenhagen', 'Olympiacos', 'Union Saint-Gilloise']

const HOUR = 3_600_000
const DAY = 24 * HOUR
const at = (iso: string) => Date.parse(iso)

interface Match {
  id: string
  stage: string
  home: string
  away: string
  kickoff: number
  knownAt: number
  homeScore: number
  awayScore: number
}

export class FakeUcl implements OddsApi {
  now = new Date(0)
  readonly matches: Match[] = []
  readonly tieWinners = new Map<string, string>() // "stage|teamA|teamB" -> team through
  readonly strength = new Map<string, number>()
  champion = ''
  used = 0
  private month = ''
  private usedThisMonth = 0
  private credits: CreditInfo = { used: null, remaining: null }

  constructor(private opts: { finalLevel?: boolean } = {}) {
    ;[...BYES, ...PLAYOFF, ...OUT].forEach((t, i) => this.strength.set(t, 3 - i * 0.07))
    this.build()
  }

  private s(t: string) {
    return this.strength.get(t)!
  }

  private build() {
    // Last league-phase matchday: all 36 teams play (the pool must ignore these).
    const all = [...BYES, ...PLAYOFF, ...OUT]
    for (let i = 0; i < 18; i++) {
      this.matches.push({ id: `l${i}`, stage: 'League', home: all[i], away: all[35 - i], kickoff: at('2027-01-27T20:00:00Z') + (i % 2) * DAY, knownAt: at('2027-01-01T00:00:00Z'), homeScore: 1, awayScore: 1 })
    }

    let n = 0
    const tie = (stage: string, a: string, b: string, leg1: number, leg2: number, knownAt: number) => {
      // a = stronger seed hosts the second leg. Patterns by n % 3:
      // 0: a wins both legs; 1: level on aggregate, a through on penalties; 2: b wins leg 1 2-0, a wins leg 2 1-0, b through.
      const k = n++ % 3
      const stronger = this.s(a) >= this.s(b) ? a : b
      const weaker = stronger === a ? b : a
      let l1: [number, number], l2: [number, number], through: string
      if (k === 0) [l1, l2, through] = [[0, 1], [2, 0], stronger]
      else if (k === 1) [l1, l2, through] = [[1, 0], [1, 0], stronger]
      else [l1, l2, through] = [[2, 0], [1, 0], weaker]
      // Leg 1: weaker at home; leg 2: stronger at home. Scores are [home, away].
      this.matches.push({ id: `${stage}-${n}-1`, stage, home: weaker, away: stronger, kickoff: leg1, knownAt, homeScore: l1[0], awayScore: l1[1] })
      this.matches.push({ id: `${stage}-${n}-2`, stage, home: stronger, away: weaker, kickoff: leg2, knownAt, homeScore: l2[0], awayScore: l2[1] })
      this.tieWinners.set([stage, ...[a, b].sort()].join('|'), through)
      return through
    }

    const round = (stage: string, pairs: [string, string][], leg1Day: string, leg2Day: string, knownAt: number) =>
      pairs.map(([a, b], i) => {
        const day = i % 2
        return tie(stage, a, b, at(`${leg1Day}T20:00:00Z`) + day * DAY, at(`${leg2Day}T20:00:00Z`) + day * DAY, knownAt)
      })

    // Play-offs: 9th v 24th etc. Draw on 30 Jan, both legs listed straight away.
    const po = round('Knockout play-offs', PLAYOFF.slice(0, 8).map((t, i) => [t, PLAYOFF[15 - i]]), '2027-02-16', '2027-02-23', at('2027-01-30T12:00:00Z'))
    // R16: byes v play-off winners, listed after the play-offs.
    const r16 = round('Round of 16', BYES.map((t, i) => [t, po[7 - i]]), '2027-03-09', '2027-03-16', at('2027-02-26T12:00:00Z'))
    const qf = round('Quarter-finals', [0, 1, 2, 3].map((i) => [r16[i], r16[7 - i]]), '2027-04-06', '2027-04-13', at('2027-03-20T12:00:00Z'))
    const sf = round('Semi-finals', [[qf[0], qf[3]], [qf[1], qf[2]]], '2027-04-27', '2027-05-04', at('2027-04-16T12:00:00Z'))
    const [a, b] = sf
    const stronger = this.s(a) >= this.s(b) ? a : b
    const level = !!this.opts.finalLevel
    this.matches.push({ id: 'final', stage: 'Final', home: a, away: b, kickoff: at('2027-06-05T19:00:00Z'), knownAt: at('2027-05-06T12:00:00Z'), homeScore: level ? 1 : stronger === a ? 1 : 0, awayScore: level ? 1 : stronger === b ? 1 : 0 })
    this.champion = stronger
  }

  tieWinner(stage: string, a: string, b: string) {
    return this.tieWinners.get([stage, ...[a, b].sort()].join('|'))
  }

  /** The Odds API's free plan: 500 credits a month. */
  private charge(cost: number) {
    const month = this.now.toISOString().slice(0, 7)
    if (month !== this.month) {
      this.month = month
      this.usedThisMonth = 0
    }
    this.used += cost
    this.usedThisMonth += cost
    this.credits = { used: cost, remaining: 500 - this.usedThisMonth }
  }

  lastCredits() {
    return this.credits
  }

  private event(m: Match): ApiEvent {
    return { id: m.id, sport_key: UCL, commence_time: new Date(m.kickoff).toISOString(), home_team: m.home, away_team: m.away }
  }

  private listed(m: Match, now: number) {
    return m.knownAt <= now
  }

  async sports(): Promise<ApiSport[]> {
    this.charge(0)
    return [
      { key: UCL, group: 'Soccer', title: 'UEFA Champions League', description: 'European Cup', active: true, has_outrights: false },
      { key: `${UCL}_qualification`, group: 'Soccer', title: 'UCL Qualification', description: '', active: false, has_outrights: false },
    ]
  }

  async events(sportKey: string): Promise<ApiEvent[]> {
    this.charge(0)
    if (sportKey !== UCL) return []
    const now = this.now.getTime()
    return this.matches.filter((m) => this.listed(m, now) && now < m.kickoff + 2 * HOUR).map((m) => this.event(m))
  }

  async h2h(sportKey: string): Promise<ApiOddsEvent[]> {
    this.charge(1)
    if (sportKey !== UCL) return []
    const now = this.now.getTime()
    return this.matches
      .filter((m) => this.listed(m, now) && now < m.kickoff)
      .map((m) => {
        const p = 1 / (1 + Math.exp(-(this.s(m.home) - this.s(m.away) + 0.2) * 1.5))
        const d = 0.25
        const price = (x: number) => Math.round((1 / (x * 1.05)) * 100) / 100
        return {
          ...this.event(m),
          bookmakers: [{ key: 'book', title: 'Book', markets: [{ key: 'h2h', outcomes: [
            { name: m.home, price: price((1 - d) * p) },
            { name: m.away, price: price((1 - d) * (1 - p)) },
            { name: 'Draw', price: price(d) },
          ] }] }],
        }
      })
  }

  async outrights(): Promise<ApiOddsEvent[]> {
    this.charge(1)
    throw new Error('Odds API 404: unknown sport')
  }

  async scores(sportKey: string): Promise<ApiScore[]> {
    this.charge(2)
    if (sportKey !== UCL) return []
    const now = this.now.getTime()
    return this.matches
      .filter((m) => this.listed(m, now) && m.kickoff < now + 2 * DAY && now - m.kickoff < 3 * DAY)
      .map((m) => ({
        ...this.event(m),
        completed: now >= m.kickoff + 2 * HOUR,
        scores: now >= m.kickoff ? [{ name: m.home, score: String(m.homeScore) }, { name: m.away, score: String(m.awayScore) }] : null,
      }))
  }
}
