import Link from 'next/link'
import PLChart from '@/components/PLChart'
import { currentPlayer } from '@/lib/auth'
import { listTournaments } from '@/lib/tournaments'
import { loadTournament, money, pts, type SearchParams } from '@/lib/page-data'
import { groupStandings, knockoutStandings } from '@/lib/standings'
import { flag } from '@/lib/teams'

export default async function StandingsPage({ searchParams }: { searchParams: SearchParams }) {
  const { db, t } = await loadTournament(searchParams)
  if (!t) return <p className="muted">No tournament yet.</p>
  const me = await currentPlayer()
  const [group, ko, all] = await Promise.all([groupStandings(db, t), knockoutStandings(db, t, me?.id ?? null), listTournaments(db)])
  const Bot = ({ b }: { b: string | null }) => (b ? <span className="pill">bot</span> : null)

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Standings: {t.name}</h1>
        {all.length > 1 && (
          <div className="tabs">
            {all.filter((x) => x.status !== 'archived').map((x) => (
              <Link key={x.id} href={`/standings?t=${x.id}`} className={`tab ${x.id === t.id ? 'active' : ''}`}>{x.name}</Link>
            ))}
          </div>
        )}
      </div>

      <h2>Match picks</h2>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th />
              <th>Player</th>
              <th className="r">P/L</th>
              <th className="r">Won</th>
              <th className="r" title="Picks made automatically because the player missed the deadline">Auto</th>
            </tr>
          </thead>
          <tbody>
            {group.rows.map((r, i) => (
              <tr key={r.participant.id} className={r.participant.id === me?.id ? 'me' : ''}>
                <td className="rank">{i + 1}</td>
                <td>{r.participant.name} <Bot b={r.participant.bot_strategy} /></td>
                <td className={`r num ${r.pl >= 0 ? 'pos' : 'neg'}`}>{money(r.pl)}</td>
                <td className="r num">{r.won}/{r.settled}</td>
                <td className={`r num ${r.auto ? '' : 'muted'}`}>{r.participant.bot_strategy ? '–' : r.auto}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small" style={{ marginTop: 8 }}>
          Perfect-hindsight P/L so far: {money(group.maxPossible)}. Bots play a fixed strategy every match as benchmarks.
        </p>
      </div>
      {group.series.length > 1 && (
        <div className="card">
          <PLChart
            players={group.rows.map((r) => ({ id: r.participant.id, name: r.participant.name, bot: !!r.participant.bot_strategy }))}
            series={group.series}
          />
        </div>
      )}

      <h2>Champion tokens</h2>
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th />
              <th>Player</th>
              <th className="r" title={t.champion ? 'Tokens on the champion × their odds' : 'Average outcome if the latest odds are right'}>
                {t.champion ? 'Points' : 'Expected'}
              </th>
              <th className="r" title="Points if the best team they still hold wins">Best case</th>
              <th>Biggest live holding</th>
            </tr>
          </thead>
          <tbody>
            {ko.rows.map((r, i) => {
              const top = r.holdings.find((h) => h.alive)
              return (
                <tr key={r.participant.id} className={r.participant.id === me?.id ? 'me' : ''}>
                  <td className="rank">{i + 1}</td>
                  <td>{r.participant.name} <Bot b={r.participant.bot_strategy} /></td>
                  <td className="r num">{pts(r.points ?? r.expected)}</td>
                  <td className="r num">{pts(r.maxPossible)}</td>
                  <td className="small">{top ? `${flag(top.team)} ${top.team} (${pts(top.payout)})` : <span className="muted">–</span>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {ko.stages.some((s) => s.window_status === 'open') && (
          <p className="muted small" style={{ marginTop: 8 }}>Tokens in the open window are hidden from others until it closes.</p>
        )}
      </div>
    </div>
  )
}
