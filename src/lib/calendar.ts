/**
 * Upcoming tournaments, shown on the home page.
 *
 * The Odds API only lists a tournament a few weeks before it starts, so this is a
 * hand-maintained calendar purely for display: the pool itself is still created
 * automatically from the API (see COMPETITIONS in formats.ts). Dates are the
 * organisers' announced opening and final days (local dates, no time zone).
 * Add new editions here as they are announced; past ones drop off automatically.
 *
 * Club competitions (fromCalendar in COMPETITIONS) also NEED an entry here to be
 * auto-created: the API lists them all season, so the entry says which part to run.
 * Its start date is when the pool begins; earlier matches are ignored. For the
 * Champions League, add next season's knockout dates (first play-off leg → final).
 *
 * Last checked: December 2026.
 */
export interface UpcomingTournament {
  sportKey: string // matches COMPETITIONS / The Odds API
  name: string
  host: string
  start: string // YYYY-MM-DD
  end: string // YYYY-MM-DD
  note?: string
}

export const UPCOMING: UpcomingTournament[] = [
  { sportKey: 'soccer_uefa_champs_league', name: 'UEFA Champions League 2026-27', host: 'Knockouts · final in Madrid', start: '2027-02-16', end: '2027-06-05', note: 'Knockout stage only' },
  { sportKey: 'soccer_concacaf_gold_cup', name: 'CONCACAF Gold Cup 2027', host: 'Host TBC', start: '2027-06-17', end: '2027-07-11', note: 'New format: 2 groups of 8' },
  { sportKey: 'soccer_africa_cup_of_nations', name: 'Africa Cup of Nations 2027', host: 'Kenya, Tanzania & Uganda', start: '2027-06-19', end: '2027-07-17' },
  { sportKey: 'soccer_afc_asian_cup', name: 'AFC Asian Cup 2027', host: 'Saudi Arabia', start: '2027-12-23', end: '2028-01-21', note: 'Moved from Jan 2027' },
  { sportKey: 'soccer_uefa_european_championship', name: 'UEFA Euro 2028', host: 'England, Scotland, Wales & Ireland', start: '2028-06-09', end: '2028-07-09' },
  { sportKey: 'soccer_conmebol_copa_america', name: 'Copa América 2028', host: 'United States', start: '2028-06-09', end: '2028-07-09' },
  { sportKey: 'soccer_fifa_world_cup', name: 'FIFA World Cup 2030', host: 'Spain, Portugal & Morocco', start: '2030-06-08', end: '2030-07-21', note: 'Dates provisional' },
]

/** Calendar entries that haven't finished yet, soonest first. */
export function upcomingTournaments(now = new Date()): UpcomingTournament[] {
  const today = now.toISOString().slice(0, 10)
  return UPCOMING.filter((u) => u.end >= today).sort((a, b) => a.start.localeCompare(b.start))
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "17 Jun – 11 Jul 2027", or "23 Dec 2027 – 21 Jan 2028" across a year end. */
export function formatDateRange(start: string, end: string): string {
  const [sy, sm, sd] = start.split('-').map(Number)
  const [ey, em, ed] = end.split('-').map(Number)
  const s = `${sd} ${MONTHS[sm - 1]}`
  const e = `${ed} ${MONTHS[em - 1]} ${ey}`
  return sy === ey ? `${s} – ${e}` : `${s} ${sy} – ${e}`
}

/** Whole days from today until the start date (negative once it has started). */
export function daysUntil(start: string, now = new Date()): number {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const [y, m, d] = start.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - today) / 86_400_000)
}
