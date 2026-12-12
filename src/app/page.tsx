import Link from 'next/link'
import { Countdown, LocalTime } from '@/components/client'
import { currentPlayer } from '@/lib/auth'
import { UpcomingTournaments } from '@/components/UpcomingTournaments'
import { loadTournament, money, pts, type SearchParams } from '@/lib/page-data'
import { groupStandings, knockoutStandings } from '@/lib/standings'
import { flag } from '@/lib/teams'
import { listTournaments } from '@/lib/tournaments'

export default async function Home({ searchParams }: { searchParams: SearchParams }) {
  const { db, t, stages, fixtures } = await loadTournament(searchParams)
  const me = await currentPlayer()
  const allTournaments = await listTournaments(db)

  if (!t) {
    return (
      <div className="stack">
        <h1>No tournament yet</h1>
        <p className="muted">
          There&apos;s no pool running right now. Here&apos;s what&apos;s coming up. An admin can also create a pool by
          hand from the Admin page.
        </p>
        <UpcomingTournaments tournaments={allTournaments} />
      </div>
    )
  }

  const now = Date.now()
  const groupSeqs = new Set(stages.filter((s) => s.kind === 'group').map((s) => s.seq))
  const myPicks = me
    ? new Set((await db.query<{ fixture_id: number }>(`select fixture_id from picks where participant_id = $1`, [me.id])).map((r) => r.fixture_id))
    : new Set<number>()
  const openGroup = fixtures.filter((f) => groupSeqs.has(f.stage_seq) && !f.locked && f.kickoff_at.getTime() > now)
  const missing = openGroup.filter((f) => !myPicks.has(f.id) && f.kickoff_at.getTime() - now < 7 * 86_400_000)
  const openWin = stages.find((s) => s.window_status === 'open')
  const [group, ko] = await Promise.all([groupStandings(db, t), knockoutStandings(db, t, me?.id ?? null)])
  const myTokens = me && openWin
    ? (await db.query<{ n: number }>(
        `select coalesce(sum(tokens), 0)::int as n from allocations where tournament_id = $1 and stage_seq = $2 and participant_id = $3`,
        [t.id, openWin.seq, me.id],
      ))[0].n
    : 0
  const upcoming = fixtures.filter((f) => f.kickoff_at.getTime() > now).slice(0, 4)
  const recent = fixtures.filter((f) => f.completed).slice(-4).reverse()
  const myGroup = me ? group.rows.findIndex((r) => r.participant.id === me.id) : -1
  const myKo = me ? ko.rows.find((r) => r.participant.id === me.id) : undefined

  return (
    <div className="stack">
      <div className="page-head">
        <h1>{t.name}</h1>
        {t.champion ? <span className="pill green">Champion: {flag(t.champion)} {t.champion}</span> : <span className="pill blue">{t.status}</span>}
      </div>

      {!me && (
        <div className="banner info">
          <span>Sign in to make your picks.</span>
          <Link className="btn small primary" href="/login">Sign in</Link>
        </div>
      )}
      {me && missing.length > 0 && (
        <div className="banner warn">
          <span>
            <b>{missing.length}</b> match{missing.length === 1 ? '' : 'es'} need{missing.length === 1 ? 's' : ''} your pick. Next
            kickoff <Countdown iso={missing[0].kickoff_at.toISOString()} />.{' '}
            <span className="muted small">
              {t.missed_pick_policy === 'favorite' ? 'If you miss one, you get the favourite.' : 'If you miss one, you lose the stake.'}
            </span>
          </span>
          <Link className="btn small primary" href="/picks">Make picks</Link>
        </div>
      )}
      {me && openGroup.length > 0 && missing.length === 0 && (
        <div className="banner good"><span>You&apos;re all caught up on match picks.</span></div>
      )}
      {openWin && (
        <div className="banner info">
          <span>
            <b>{openWin.name} champion window is open</b>
            {openWin.window_closes_at && <> — closes <Countdown iso={openWin.window_closes_at.toISOString()} /></>}.
            {me && <> You&apos;ve placed {myTokens} of {t.tokens_per_window} tokens.</>}
          </span>
          <Link className="btn small primary" href="/champion">Place tokens</Link>
        </div>
      )}

      <div className="grid2">
        <div className="card stat">
          <span className="muted small">Match picks: {me ? 'your P/L' : 'leader'}</span>
          {me && myGroup >= 0 ? (
            <>
              <b className={group.rows[myGroup].pl >= 0 ? 'pos' : 'neg'}>{money(group.rows[myGroup].pl)}</b>
              <span className="muted small">#{myGroup + 1} of {group.rows.length} · {group.rows[myGroup].settled} settled</span>
            </>
          ) : group.rows[0] ? (
            <>
              <b>{money(group.rows[0].pl)}</b>
              <span className="muted small">{group.rows[0].participant.name}</span>
            </>
          ) : null}
        </div>
        <div className="card stat">
          <span className="muted small">Champion tokens: {t.champion ? 'final points' : 'expected points'}</span>
          {me && myKo ? (
            <>
              <b>{pts(myKo.points ?? myKo.expected)}</b>
              <span className="muted small">Best case {pts(myKo.maxPossible)} · {myKo.holdings.filter((h) => h.alive).length} team(s) alive</span>
            </>
          ) : (
            <span className="muted small">Opens before {stages.find((s) => s.has_window)?.name.toLowerCase() ?? 'the knockouts'}</span>
          )}
        </div>
      </div>

      <div className="grid2">
        <div className="card">
          <h2>Coming up</h2>
          {upcoming.length === 0 && <p className="muted small">No fixtures listed yet.</p>}
          <table>
            <tbody>
              {upcoming.map((f) => (
                <tr key={f.id}>
                  <td>{flag(f.home_team)} {f.home_team} v {f.away_team} {flag(f.away_team)}</td>
                  <td className="r muted small"><LocalTime iso={f.kickoff_at.toISOString()} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h2>Latest results</h2>
          {recent.length === 0 && <p className="muted small">No results yet.</p>}
          <table>
            <tbody>
              {recent.map((f) => (
                <tr key={f.id}>
                  <td>{flag(f.home_team)} {f.home_team}</td>
                  <td className="num">{f.home_score}–{f.away_score}</td>
                  <td>{f.away_team} {flag(f.away_team)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2>Leaderboard: match picks</h2>
        <table>
          <tbody>
            {group.rows.slice(0, 6).map((r, i) => (
              <tr key={r.participant.id} className={r.participant.id === me?.id ? 'me' : ''}>
                <td className="rank">{i + 1}</td>
                <td>{r.participant.name} {r.participant.bot_strategy && <span className="pill">bot</span>}</td>
                <td className={`r num ${r.pl >= 0 ? 'pos' : 'neg'}`}>{money(r.pl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small" style={{ marginTop: 8 }}><Link href="/standings" className="muted">Full standings →</Link></p>
      </div>

      <UpcomingTournaments tournaments={allTournaments} title="Next tournaments" />
    </div>
  )
}
