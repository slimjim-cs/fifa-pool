import Link from 'next/link'
import { daysUntil, formatDateRange, upcomingTournaments } from '@/lib/calendar'
import type { Tournament } from '@/lib/types'

function whenLabel(days: number): string {
  if (days <= 0) return 'Under way'
  if (days === 1) return 'Tomorrow'
  if (days < 60) return `In ${days} days`
  const months = Math.round(days / 30.4)
  return months < 24 ? `In ${months} months` : `In ${Math.round(days / 365)} years`
}

/** Calendar of the next tournaments, with a link when a pool for one is already running. */
export function UpcomingTournaments({ tournaments, title = 'Upcoming tournaments' }: { tournaments: Tournament[]; title?: string }) {
  const list = upcomingTournaments()
  if (list.length === 0) return null
  return (
    <div className="card">
      <h2>{title}</h2>
      <table>
        <tbody>
          {list.map((u) => {
            // Same competition and edition (auto-created pools are named with their year).
            const year = u.name.match(/\d{4}/)?.[0] ?? ''
            const pool = tournaments.find((t) => t.sport_key === u.sportKey && t.status === 'active' && t.name.includes(year))
            return (
              <tr key={u.name}>
                <td>
                  <b>{u.name}</b>
                  <div className="muted small">
                    {u.host}
                    {u.note && <> · {u.note}</>}
                  </div>
                </td>
                <td className="muted small">{formatDateRange(u.start, u.end)}</td>
                <td className="r">
                  {pool ? (
                    <Link className="pill green" href={`/?t=${pool.id}`}>Pool open</Link>
                  ) : (
                    <span className="pill">{whenLabel(daysUntil(u.start))}</span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="muted small" style={{ marginTop: 8 }}>
        Each pool sets itself up automatically once bookmakers list the fixtures, usually a few weeks before kickoff.
      </p>
    </div>
  )
}
