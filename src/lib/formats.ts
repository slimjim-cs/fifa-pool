export type StageKind = 'group' | 'knockout' | 'placement'

export interface StageDef {
  name: string
  kind: StageKind
  matchCount: number // fixtures, so a two-legged round of 8 ties is 16
  legs?: number // 2 = two-legged ties decided on aggregate (default 1)
  byes?: number // teams that skip earlier rounds and join at this stage
}

export interface FormatDef {
  label: string
  stages: StageDef[]
  /** Match picks run on every stage, not just the group stage (club competitions). */
  picksAllStages?: boolean
}

const G = (n: number): StageDef => ({ name: 'Group stage', kind: 'group', matchCount: n })
const R32: StageDef = { name: 'Round of 32', kind: 'knockout', matchCount: 16 }
const R16: StageDef = { name: 'Round of 16', kind: 'knockout', matchCount: 8 }
const QF: StageDef = { name: 'Quarter-finals', kind: 'knockout', matchCount: 4 }
const SF: StageDef = { name: 'Semi-finals', kind: 'knockout', matchCount: 2 }
const THIRD: StageDef = { name: 'Third-place match', kind: 'placement', matchCount: 1 }
const FINAL: StageDef = { name: 'Final', kind: 'knockout', matchCount: 1 }

/**
 * Fixtures are assigned to stages in kickoff order by these match counts, so the
 * order must match the real schedule (the third-place match is played before the final).
 */
export const FORMATS: Record<string, FormatDef> = {
  teams48: { label: '48 teams: 12 groups, Round of 32 (World Cup 2026+)', stages: [G(72), R32, R16, QF, SF, THIRD, FINAL] },
  teams32: { label: '32 teams: 8 groups, Round of 16 (World Cup 1998–2022)', stages: [G(48), R16, QF, SF, THIRD, FINAL] },
  teams24: { label: '24 teams: 6 groups, Round of 16, no 3rd-place match (Euro)', stages: [G(36), R16, QF, SF, FINAL] },
  teams24_third: { label: '24 teams: 6 groups, Round of 16, 3rd-place match (AFCON, Asian Cup)', stages: [G(36), R16, QF, SF, THIRD, FINAL] },
  teams16_third: { label: '16 teams: 4 groups, quarter-finals, 3rd-place match (Copa América)', stages: [G(24), QF, SF, THIRD, FINAL] },
  teams16: { label: '16 teams: 4 groups, quarter-finals, no 3rd-place match (Gold Cup to 2025)', stages: [G(24), QF, SF, FINAL] },
  // Champions League from the knockout phase: play-offs (teams 9–24 of the league phase),
  // then the top 8 join in the Round of 16. Every round but the final is two-legged.
  ucl_knockout: {
    label: 'Champions League knockouts: play-offs, R16 (+8 byes), QF, SF two-legged; one-off final',
    picksAllStages: true,
    stages: [
      { name: 'Knockout play-offs', kind: 'knockout', matchCount: 16, legs: 2 },
      { name: 'Round of 16', kind: 'knockout', matchCount: 16, legs: 2, byes: 8 },
      { name: 'Quarter-finals', kind: 'knockout', matchCount: 8, legs: 2 },
      { name: 'Semi-finals', kind: 'knockout', matchCount: 4, legs: 2 },
      FINAL,
    ],
  },
  // Gold Cup 2027+: 2 groups of 8, each team plays 4 of its group (32 matches), top 4 of each group advance.
  teams16_two_groups: { label: '16 teams: 2 groups of 8 (4 games each), quarter-finals (Gold Cup 2027+)', stages: [G(32), QF, SF, FINAL] },
}

/**
 * Default champion windows: one before the group stage ("opening odds") and one
 * before every knockout round except the final.
 */
export function defaultHasWindow(stages: StageDef[], index: number): boolean {
  const s = stages[index]
  if (s.kind === 'placement') return false
  if (index === stages.length - 1) return false // the final
  return true
}

export interface CompetitionPreset {
  sportKey: string
  name: string
  format: keyof typeof FORMATS
  /**
   * Club competitions run all season, so the API always lists them. A pool is only
   * auto-created from a matching entry in the calendar (src/lib/calendar.ts), whose
   * start date also sets starts_after (earlier matches are ignored).
   */
  fromCalendar?: boolean
}

/**
 * Tournaments the app knows how to run (men's international, plus the Champions League). When one of these
 * becomes active on The Odds API, the daily sync creates a tournament for it
 * automatically (disable with AUTO_CREATE_TOURNAMENTS=false). The outright
 * (winner) market is discovered at runtime, since the API only lists it some years.
 */
export const COMPETITIONS: CompetitionPreset[] = [
  { sportKey: 'soccer_fifa_world_cup', name: 'FIFA World Cup', format: 'teams48' },
  { sportKey: 'soccer_uefa_european_championship', name: 'UEFA Euro', format: 'teams24' },
  { sportKey: 'soccer_conmebol_copa_america', name: 'Copa América', format: 'teams16_third' },
  { sportKey: 'soccer_africa_cup_of_nations', name: 'Africa Cup of Nations', format: 'teams24_third' },
  { sportKey: 'soccer_concacaf_gold_cup', name: 'CONCACAF Gold Cup', format: 'teams16_two_groups' },
  { sportKey: 'soccer_afc_asian_cup', name: 'AFC Asian Cup', format: 'teams24_third' },
  { sportKey: 'soccer_uefa_champs_league', name: 'UEFA Champions League', format: 'ucl_knockout', fromCalendar: true },
]
