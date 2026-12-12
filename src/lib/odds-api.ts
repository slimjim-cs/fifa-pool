/**
 * Typed client for The Odds API v4 (https://the-odds-api.com/liveapi/guides/v4/).
 *
 * Credit costs (free plan = 500/month):
 *   /sports            free
 *   /sports/x/events   free   -> used for fixture discovery, as often as we like
 *   /sports/x/odds     1 per region per market
 *   /sports/x/scores   1, or 2 with daysFrom
 */

export interface ApiSport {
  key: string
  group: string
  title: string
  description: string
  active: boolean
  has_outrights: boolean
}

export interface ApiEvent {
  id: string
  sport_key: string
  commence_time: string
  home_team: string
  away_team: string
}

export interface ApiOutcome {
  name: string
  price: number
}

export interface ApiBookmaker {
  key: string
  title: string
  markets: { key: string; outcomes: ApiOutcome[] }[]
}

export interface ApiOddsEvent extends ApiEvent {
  bookmakers: ApiBookmaker[]
}

export interface ApiScore extends ApiEvent {
  completed: boolean
  scores: { name: string; score: string }[] | null
}

export interface CreditInfo {
  used: number | null // cost of this call
  remaining: number | null
}

export interface OddsApi {
  sports(): Promise<ApiSport[]>
  events(sportKey: string): Promise<ApiEvent[]>
  h2h(sportKey: string): Promise<ApiOddsEvent[]>
  outrights(outrightKey: string): Promise<ApiOddsEvent[]>
  scores(sportKey: string): Promise<ApiScore[]>
  /** Credits info from the most recent call. */
  lastCredits(): CreditInfo
}

export class OddsApiError extends Error {
  constructor(message: string, public status?: number) {
    super(message)
  }
}

const BASE = 'https://api.the-odds-api.com/v4'

export class HttpOddsApi implements OddsApi {
  private credits: CreditInfo = { used: null, remaining: null }

  constructor(
    private apiKey: string,
    private regions = process.env.ODDS_API_REGIONS || 'eu',
  ) {}

  lastCredits() {
    return this.credits
  }

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const qs = new URLSearchParams({ ...params, apiKey: this.apiKey })
    const res = await fetch(`${BASE}${path}?${qs}`, { cache: 'no-store' })
    const num = (h: string) => {
      const v = res.headers.get(h)
      return v === null ? null : Number(v)
    }
    this.credits = { used: num('x-requests-last'), remaining: num('x-requests-remaining') }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new OddsApiError(`Odds API ${res.status} on ${path}: ${body.slice(0, 200)}`, res.status)
    }
    return res.json() as Promise<T>
  }

  sports() {
    return this.get<ApiSport[]>('/sports/', { all: 'true' })
  }
  events(sportKey: string) {
    return this.get<ApiEvent[]>(`/sports/${sportKey}/events`)
  }
  h2h(sportKey: string) {
    return this.get<ApiOddsEvent[]>(`/sports/${sportKey}/odds/`, {
      regions: this.regions,
      markets: 'h2h',
      oddsFormat: 'decimal',
    })
  }
  outrights(outrightKey: string) {
    return this.get<ApiOddsEvent[]>(`/sports/${outrightKey}/odds/`, {
      regions: this.regions,
      markets: 'outrights',
      oddsFormat: 'decimal',
    })
  }
  scores(sportKey: string) {
    return this.get<ApiScore[]>(`/sports/${sportKey}/scores/`, { daysFrom: '3' })
  }
}

export function getOddsApi(): OddsApi | null {
  const key = process.env.ODDS_API_KEY?.trim().replace(/^['"]|['"]$/g, '')
  return key ? new HttpOddsApi(key) : null
}
