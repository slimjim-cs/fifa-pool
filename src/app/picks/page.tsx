import Link from 'next/link'
import MatchCard, { type MatchCardData } from '@/components/MatchCard'
import { LocalTime } from '@/components/client'
import { currentPlayer } from '@/lib/auth'
import { doubleChance, impliedProbs } from '@/lib/odds-math'
import { loadTournament, type SearchParams } from '@/lib/page-data'
import { pickProfit } from '@/lib/standings'
import { flag } from '@/lib/teams'
import { type Pick, fixtureOdds } from '@/lib/types'

const VIEWS = [
  { key: 'todo', label: 'Needs pick' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'results', label: 'Results' },
  { key: 'all', label: 'All' },
]

export default async function PicksPage({ searchParams }: { searchParams: SearchParams }) {
  const { db, t, stages, fixtures, sp } = await loadTournament(searchParams)
  if (!t) return <p className="muted">No tournament yet.</p>
  const me = await currentPlayer()
  const view = typeof sp.view === 'string' ? sp.view : me ? 'todo' : 'upcoming'

  const groupSeqs = new Set(stages.filter((s) => s.has_picks).map((s) => s.seq))
  const everyStage = stages.some((s) => s.has_picks && s.kind !== 'group')
  const group = fixtures.filter((f) => groupSeqs.has(f.stage_seq))
  const picks = await db.query<Pick & { name: string }>(
    `select p.*, pa.name from picks p join participants pa on pa.id = p.participant_id
     join fixtures f on f.id = p.fixture_id where f.tournament_id = $1`,
    [t.id],
  )
  const now = Date.now()
  const mine = new Map(picks.filter((p) => p.participant_id === me?.id).map((p) => [p.fixture_id, p]))

  const shown = group.filter((f) => {
    const open = !f.locked && f.kickoff_at.getTime() > now
    if (view === 'todo') return open && !mine.has(f.id)
    if (view === 'upcoming') return open
    if (view === 'results') return f.locked
    return true
  })
  if (view === 'results') shown.reverse()

  const cards: MatchCardData[] = shown.map((f) => {
    const odds = fixtureOdds(f)
    const my = mine.get(f.id)
    return {
      id: f.id,
      home: f.home_team,
      away: f.away_team,
      homeFlag: flag(f.home_team),
      awayFlag: flag(f.away_team),
      kickoff: f.kickoff_at.toISOString(),
      odds: odds && { H: odds.home, D: odds.draw, A: odds.away, HD: doubleChance(odds.home, odds.draw), AD: doubleChance(odds.away, odds.draw) },
      probs: odds && impliedProbs(odds),
      locked: f.locked,
      completed: f.completed,
      score: f.completed ? `${f.home_score}–${f.away_score}` : null,
      result: f.result,
      myPick: my?.pick ?? null,
      mySource: my?.source ?? null,
      myProfit: my ? pickProfit(f, my, t.stake) : null,
      // Everyone's picks are revealed at kickoff, not before.
      others: f.locked
        ? picks.filter((p) => p.fixture_id === f.id && p.participant_id !== me?.id).map((p) => ({ name: p.name, pick: p.pick, source: p.source }))
        : [],
      review: f.needs_review,
      stake: t.stake,
    }
  })

  // Group by date (UTC); headers render in the viewer's time zone.
  const days: { key: string; iso: string; cards: MatchCardData[] }[] = []
  for (const c of cards) {
    const key = c.kickoff.slice(0, 10)
    if (days.at(-1)?.key !== key) days.push({ key, iso: c.kickoff, cards: [] })
    days.at(-1)!.cards.push(c)
  }

  const todo = group.filter((f) => !f.locked && f.kickoff_at.getTime() > now && !mine.has(f.id)).length
  const q = (v: string) => `/picks?view=${v}${sp.t ? `&t=${sp.t}` : ''}`

  return (
    <div>
      <div className="page-head">
        <h1>Match picks</h1>
        <div className="tabs">
          {VIEWS.map((v) => (
            <Link key={v.key} href={q(v.key)} className={`tab ${view === v.key ? 'active' : ''}`}>
              {v.label}
              {v.key === 'todo' && me && todo > 0 ? ` (${todo})` : ''}
            </Link>
          ))}
        </div>
      </div>
      <p className="muted small" style={{ marginBottom: 8 }}>
        ${t.stake} on every {everyStage ? '' : 'group '}match{stages.some((s) => s.legs > 1) ? ' (each leg of a two-legged tie counts separately)' : ''}. You can change a pick until kickoff; everyone is paid at the odds shown at kickoff.
        Missed picks become {t.missed_pick_policy === 'favorite' ? 'the favourite' : 'a lost stake'} (marked *).
      </p>
      {!me && (
        <div className="banner info"><span><Link href="/login">Sign in</Link> to make picks.</span></div>
      )}
      {days.length === 0 && (
        <div className="card muted" style={{ marginTop: 16 }}>
          {view === 'todo' ? 'Nothing to pick right now. 🎉' : 'No matches here yet.'}
        </div>
      )}
      {days.map((d) => (
        <section key={d.key}>
          <div className="day-head"><LocalTime iso={d.iso} format="day" /></div>
          {d.cards.map((c) => (
            <MatchCard key={c.id} d={c} canPick={!!me} />
          ))}
        </section>
      ))}
    </div>
  )
}
