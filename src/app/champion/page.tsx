import Link from 'next/link'
import AllocationForm from '@/components/AllocationForm'
import { Countdown, LocalTime } from '@/components/client'
import { currentPlayer } from '@/lib/auth'
import { loadTournament, pts, type SearchParams } from '@/lib/page-data'
import { knockoutStandings } from '@/lib/standings'
import { flag } from '@/lib/teams'
import type { Allocation, WindowOdds } from '@/lib/types'

const STATUS_LABEL = { pending: 'not open yet', open: 'open', closed: 'closed', skipped: 'skipped' } as const

export default async function ChampionPage({ searchParams }: { searchParams: SearchParams }) {
  const { db, t, stages } = await loadTournament(searchParams)
  if (!t) return <p className="muted">No tournament yet.</p>
  const me = await currentPlayer()
  const windows = stages.filter((s) => s.has_window)
  const open = windows.find((s) => s.window_status === 'open')
  const next = windows.find((s) => s.window_status === 'pending')

  const odds = await db.query<WindowOdds>(`select * from window_odds where tournament_id = $1 order by decimal_odds, team`, [t.id])
  const allocations = await db.query<Allocation & { name: string }>(
    `select a.*, p.name from allocations a join participants p on p.id = a.participant_id where a.tournament_id = $1 order by p.name`,
    [t.id],
  )
  const ko = await knockoutStandings(db, t, me?.id ?? null)
  const mine = me ? ko.rows.find((r) => r.participant.id === me.id) : undefined
  const oddsOf = new Map(odds.map((o) => [`${o.stage_seq}|${o.team}`, o.decimal_odds]))

  const initial: Record<string, number> = {}
  if (open && me) {
    for (const a of allocations.filter((x) => x.stage_seq === open.seq && x.participant_id === me.id && x.source === 'manual')) {
      initial[a.team] = a.tokens
    }
  }

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Champion tokens</h1>
        <Link href="/rules" className="muted small">How it works</Link>
      </div>
      <p className="muted small">
        Before each knockout round you get {t.tokens_per_window} fresh tokens to put on who will win the whole tournament,
        at that moment&apos;s odds. When the champion is crowned, every token on them pays its locked-in odds. Being
        knocked out of a round doesn&apos;t knock you out of the game.
      </p>

      <div className="timeline">
        {windows.map((s) => (
          <div key={s.seq} className={`step ${s.window_status}`}>
            <div><b>{s.kind === 'group' ? 'Opening odds' : `Before ${s.name}`}</b></div>
            <div className="muted">
              {STATUS_LABEL[s.window_status]}
              {s.window_status === 'open' && s.window_closes_at && <> · closes <Countdown iso={s.window_closes_at.toISOString()} /></>}
            </div>
          </div>
        ))}
      </div>

      {open ? (
        <>
          <h2>
            {open.kind === 'group' ? 'Opening odds' : `Before the ${open.name}`}: place your {t.tokens_per_window} tokens
          </h2>
          <p className="muted small">
            {open.window_closes_at ? <>Closes <LocalTime iso={open.window_closes_at.toISOString()} /> (first kickoff). </> : null}
            Unplaced tokens {t.missed_pick_policy === 'favorite' ? 'go on the favourite' : 'are lost'} when it closes. {open.window_note}
          </p>
          {me ? (
            <AllocationForm
              tournamentId={t.id}
              stageSeq={open.seq}
              total={t.tokens_per_window}
              initial={initial}
              teams={odds.filter((o) => o.stage_seq === open.seq).map((o) => ({ team: o.team, flag: flag(o.team), odds: o.decimal_odds, source: o.source }))}
            />
          ) : (
            <div className="banner info"><span><Link href="/login">Sign in</Link> to place tokens.</span></div>
          )}
        </>
      ) : (
        <div className="card muted">
          {t.champion
            ? `${flag(t.champion)} ${t.champion} won the tournament.`
            : next
              ? `The next window opens automatically as soon as the ${next.kind === 'group' ? 'group-stage fixtures are' : `${next.name} line-up is`} known.`
              : 'No more windows this tournament. Good luck!'}
        </div>
      )}

      {mine && mine.holdings.length > 0 && (
        <>
          <h2>Your portfolio</h2>
          <div className="card">
            <div className="grid2" style={{ marginBottom: 10 }}>
              <div className="stat"><span className="muted small">{t.champion ? 'Final points' : 'Expected points'}</span><b>{pts(mine.points ?? mine.expected)}</b></div>
              <div className="stat"><span className="muted small">Best case</span><b>{pts(mine.maxPossible)}</b></div>
            </div>
            <table>
              <thead><tr><th>Team</th><th className="r">Tokens</th><th className="r">Pays if champion</th></tr></thead>
              <tbody>
                {mine.holdings.map((h) => (
                  <tr key={h.team} style={{ opacity: h.alive ? 1 : 0.45 }}>
                    <td>{flag(h.team)} {h.team} {!h.alive && <span className="pill red">out</span>}</td>
                    <td className="r num">{h.tokens}</td>
                    <td className="r num">{pts(h.payout)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {windows.filter((s) => s.window_status === 'closed').reverse().map((s) => {
        const rows = allocations.filter((a) => a.stage_seq === s.seq)
        const byPlayer = new Map<string, { team: string; tokens: number; auto: boolean }[]>()
        for (const a of rows) {
          if (!byPlayer.has(a.name)) byPlayer.set(a.name, [])
          byPlayer.get(a.name)!.push({ team: a.team, tokens: a.tokens, auto: a.source === 'auto' })
        }
        return (
          <details key={s.seq} className="card">
            <summary><b>{s.kind === 'group' ? 'Opening odds' : `Before ${s.name}`}</b> <span className="muted small">— everyone&apos;s tokens</span></summary>
            <div className="table-wrap" style={{ marginTop: 10 }}>
              <table>
                <tbody>
                  {[...byPlayer].map(([name, list]) => (
                    <tr key={name}>
                      <td style={{ whiteSpace: 'nowrap' }}>{name}</td>
                      <td>
                        <span className="others">
                          {list.sort((a, b) => b.tokens - a.tokens).map((x) => (
                            <span key={x.team + x.auto} className={`pill ${ko.alive.has(x.team) ? 'blue' : ''}`}>
                              {flag(x.team)} {x.team} ×{x.tokens} @ {oddsOf.get(`${s.seq}|${x.team}`)?.toFixed(2)}{x.auto ? '*' : ''}
                            </span>
                          ))}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted small">* placed automatically</p>
            </div>
          </details>
        )
      })}
    </div>
  )
}
