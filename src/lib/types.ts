import type { Outcome, PickType } from './odds-math'
import type { StageKind } from './formats'

export interface Tournament {
  id: number
  name: string
  sport_key: string
  outright_key: string | null
  format: string
  stake: number
  tokens_per_window: number
  missed_pick_policy: 'favorite' | 'loss'
  status: 'active' | 'complete' | 'archived'
  champion: string | null
  created_at: Date
  starts_after: Date | null
  extra_teams: string[]
  known_teams: string[]
}

export interface Stage {
  tournament_id: number
  seq: number
  name: string
  kind: StageKind
  match_count: number
  legs: number
  byes: number
  has_picks: boolean
  has_window: boolean
  window_status: 'pending' | 'open' | 'closed' | 'skipped'
  window_opened_at: Date | null
  window_closes_at: Date | null
  window_note: string | null
}

export interface Fixture {
  id: number
  tournament_id: number
  api_id: string | null
  stage_seq: number
  stage_locked: boolean
  home_team: string
  away_team: string
  kickoff_at: Date
  odds_home: number | null
  odds_draw: number | null
  odds_away: number | null
  odds_books: number | null
  odds_updated_at: Date | null
  locked: boolean
  completed: boolean
  home_score: number | null
  away_score: number | null
  result: Outcome | null
  winner: string | null
  manual: boolean
  needs_review: string | null
}

export interface Participant {
  id: number
  name: string
  pin_hash: string | null
  bot_strategy: 'favorites' | 'underdogs' | 'draws' | null
  active: boolean
  created_at: Date
}

export interface Pick {
  fixture_id: number
  participant_id: number
  pick: PickType | null
  source: 'manual' | 'auto' | 'bot' | 'missed'
}

export interface Allocation {
  tournament_id: number
  stage_seq: number
  participant_id: number
  team: string
  tokens: number
  source: 'manual' | 'auto' | 'bot'
}

export interface WindowOdds {
  tournament_id: number
  stage_seq: number
  team: string
  decimal_odds: number
  source: 'outright' | 'model' | 'manual'
}

export function fixtureOdds(f: Pick_<Fixture, 'odds_home' | 'odds_draw' | 'odds_away'>) {
  if (f.odds_home == null || f.odds_draw == null || f.odds_away == null) return null
  return { home: f.odds_home, draw: f.odds_draw, away: f.odds_away }
}

type Pick_<T, K extends keyof T> = { [P in K]: T[P] }
