import { addParticipantAction, createTournamentAction, setExtraTeamsAction, setOddsAction, setResultAction, updateStageAction, updateTournamentAction } from '../actions'
import { DismissButton, ParticipantButtons, SyncButton } from './buttons'
import { ActionForm, LocalTime } from '@/components/client'
import { requireAdmin } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { creditsRemaining } from '@/lib/engine/context'
import { COMPETITIONS, FORMATS } from '@/lib/formats'
import { getStages, listTournaments } from '@/lib/tournaments'
import type { Fixture, Participant } from '@/lib/types'
import { env } from '@/lib/env'

export default async function AdminPage() {
  await requireAdmin()
  const db = await getDb()
  const [tournaments, participants, credits, log, state] = await Promise.all([
    listTournaments(db),
    db.query<Participant>(`select * from participants order by bot_strategy nulls first, name`),
    creditsRemaining(db),
    db.query<{ id: number; at: Date; kind: string; ok: boolean; message: string; credits_used: number | null; tournament_id: number | null }>(
      `select * from sync_log order by at desc, id desc limit 30`,
    ),
    db.query<{ last_tick_at: Date | null }>(`select last_tick_at from app_state where id = 1`),
  ])
  const attention = await db.query<Fixture & { kind: string; legs: number; tname: string }>(
    `select f.*, s.kind, s.legs, t.name as tname from fixtures f
     join stages s on s.tournament_id = f.tournament_id and s.seq = f.stage_seq
     join tournaments t on t.id = f.tournament_id
     where t.status = 'active' and (f.needs_review is not null or (f.locked and not f.completed and f.kickoff_at < now() - interval '3 hours'))
     order by f.kickoff_at`,
  )
  const stagesByT = new Map(await Promise.all(tournaments.map(async (t) => [t.id, await getStages(db, t.id)] as const)))
  const byesNeeded = (id: number) => (stagesByT.get(id) ?? []).reduce((n, s) => n + s.byes, 0)
  const missingByes = tournaments.filter((t) => t.status === 'active' && byesNeeded(t.id) > 0 && t.extra_teams.length === 0)
  const fixtureTeams = new Map(
    await Promise.all(
      tournaments.filter((t) => byesNeeded(t.id) > 0).map(async (t) => {
        const rows = await db.query<{ team: string }>(
          `select home_team as team from fixtures where tournament_id = $1 union select away_team from fixtures where tournament_id = $1`,
          [t.id],
        )
        return [t.id, new Set(rows.map((r) => r.team))] as const
      }),
    ),
  )
  const apiConfigured = !!env('ODDS_API_KEY')

  return (
    <div className="stack">
      <h1>Admin</h1>

      <div className="grid2">
        <div className="card stack">
          <h2>Sync</h2>
          <p className="small">
            Odds API: {apiConfigured ? <span className="pill green">configured</span> : <span className="pill red">ODDS_API_KEY missing</span>}{' '}
            · credits left: <b className="num">{credits ?? 'unknown'}</b>
          </p>
          <p className="small muted">
            Last automatic run: {state[0]?.last_tick_at ? <LocalTime iso={state[0].last_tick_at.toISOString()} /> : 'never'}.
            The pool syncs itself on page views (every ≤5 min) and on the scheduled cron, so you shouldn&apos;t need this button.
          </p>
          <SyncButton />
        </div>
        <div className="card stack">
          <h2>Needs attention ({attention.length + missingByes.length})</h2>
          {attention.length + missingByes.length === 0 && <p className="muted small">Nothing. Results, odds and windows are all up to date.</p>}
          {missingByes.map((t) => (
            <div key={t.id} className="card tight small">
              <b>{t.name}: enter the {byesNeeded(t.id)} teams with byes</b>
              <div className="muted">
                They skip the first round, so the first champion window can&apos;t open without them. Set them under
                Tournaments below once the draw is known.
              </div>
            </div>
          ))}
          {attention.map((f) => (
            <div key={f.id} className="card tight stack">
              <div className="small">
                <b>{f.home_team} v {f.away_team}</b> <span className="muted">· <LocalTime iso={f.kickoff_at.toISOString()} /></span>
                <div className="muted">{f.needs_review ?? 'Result not in yet'}</div>
              </div>
              <ActionForm action={setResultAction}>
                <input type="hidden" name="fixture_id" value={f.id} />
                <input name="home_score" type="number" min={0} placeholder="Home" style={{ width: 70 }} defaultValue={f.home_score ?? undefined} />
                <input name="away_score" type="number" min={0} placeholder="Away" style={{ width: 70 }} defaultValue={f.away_score ?? undefined} />
                {f.kind !== 'group' && (
                  <select name="winner" defaultValue="">
                    <option value="">{f.legs > 1 ? 'Through if level on aggregate…' : 'Winner if level…'}</option>
                    <option value={f.home_team}>{f.home_team}</option>
                    <option value={f.away_team}>{f.away_team}</option>
                  </select>
                )}
                <button className="btn small primary">Save result</button>
              </ActionForm>
              {f.needs_review?.startsWith('No odds') && (
                <ActionForm action={setOddsAction}>
                  <input type="hidden" name="fixture_id" value={f.id} />
                  <input name="home" placeholder="Home odds" style={{ width: 90 }} />
                  <input name="draw" placeholder="Draw" style={{ width: 80 }} />
                  <input name="away" placeholder="Away" style={{ width: 80 }} />
                  <button className="btn small">Set odds</button>
                </ActionForm>
              )}
              {f.needs_review && <div><DismissButton id={f.id} /></div>}
            </div>
          ))}
        </div>
      </div>

      <h2>Tournaments</h2>
      {tournaments.map((t) => (
        <details key={t.id} className="card" open={t.status === 'active'}>
          <summary>
            <b>{t.name}</b> <span className="pill">{t.status}</span> <span className="muted small">{t.sport_key}</span>
          </summary>
          <div className="stack" style={{ marginTop: 12 }}>
            <ActionForm action={updateTournamentAction}>
              <input type="hidden" name="id" value={t.id} />
              <label className="field">Name<input name="name" defaultValue={t.name} /></label>
              <label className="field">Outright (winner) market key<input name="outright_key" defaultValue={t.outright_key ?? ''} placeholder="none: odds estimated" /></label>
              <label className="field">
                Missed picks
                <select name="policy" defaultValue={t.missed_pick_policy}>
                  <option value="favorite">Auto-pick the favourite</option>
                  <option value="loss">Lose the stake</option>
                </select>
              </label>
              <label className="field">
                Status
                <select name="status" defaultValue={t.status}>
                  <option value="active">active</option>
                  <option value="complete">complete</option>
                  <option value="archived">archived (hidden)</option>
                </select>
              </label>
              <button className="btn small">Save</button>
            </ActionForm>
            {byesNeeded(t.id) > 0 && (
              <div className="card tight stack">
                <b className="small">Teams with byes ({t.extra_teams.length}/{byesNeeded(t.id)})</b>
                <p className="muted small">
                  The top {byesNeeded(t.id)} of the league phase skip the play-offs. Tick them here so they can get tokens in
                  the first champion window.{t.extra_teams.length > 0 && <> Current: {t.extra_teams.join(', ')}.</>}
                </p>
                <ActionForm action={setExtraTeamsAction} className="stack">
                  <input type="hidden" name="tournament_id" value={t.id} />
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px' }}>
                    {t.known_teams
                      .filter((name) => !fixtureTeams.get(t.id)?.has(name) || t.extra_teams.includes(name))
                      .map((name) => (
                        <label key={name} className="small">
                          <input type="checkbox" name="team" value={name} defaultChecked={t.extra_teams.includes(name)} /> {name}
                        </label>
                      ))}
                  </div>
                  <label className="field small">
                    Not listed? Type names, one per line
                    <textarea name="more" rows={2} />
                  </label>
                  <div><button className="btn small">Save teams with byes</button></div>
                </ActionForm>
              </div>
            )}
            <div className="table-wrap">
              <table>
                <thead><tr><th>Stage</th><th className="r">Matches</th><th>Window before it</th><th>Window status</th><th /></tr></thead>
                <tbody>
                  {(stagesByT.get(t.id) ?? []).map((s) => (
                    <tr key={s.seq}>
                      <td>{s.name}</td>
                      <td colSpan={2}>
                        <ActionForm action={updateStageAction}>
                          <input type="hidden" name="tournament_id" value={t.id} />
                          <input type="hidden" name="seq" value={s.seq} />
                          <input name="match_count" type="number" min={1} defaultValue={s.match_count} style={{ width: 70 }} />
                          <label className="small"><input type="checkbox" name="has_window" defaultChecked={s.has_window} disabled={s.window_status !== 'pending'} /> champion window</label>
                          <button className="btn small">Save</button>
                        </ActionForm>
                      </td>
                      <td className="small">{s.has_window ? s.window_status : '–'}{s.window_note ? <div className="muted">{s.window_note}</div> : null}</td>
                      <td />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </details>
      ))}

      <details className="card" open={tournaments.length === 0}>
        <summary><b>Create a tournament manually</b> <span className="muted small">(normally automatic)</span></summary>
        <ActionForm action={createTournamentAction} className="stack">
          <div className="form">
            <label className="field">Name<input name="name" placeholder="UEFA Euro 2028" required /></label>
            <label className="field">
              Odds API competition key
              <input name="sport_key" list="sport-keys" placeholder="soccer_uefa_european_championship" required />
              <datalist id="sport-keys">
                {COMPETITIONS.map((c) => <option key={c.sportKey} value={c.sportKey}>{c.name}</option>)}
              </datalist>
            </label>
            <label className="field">Outright key (optional)<input name="outright_key" placeholder="e.g. soccer_fifa_world_cup_winner" /></label>
          </div>
          <div className="form">
            <label className="field">
              Format
              <select name="format">
                {Object.entries(FORMATS).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}
              </select>
            </label>
            <label className="field">Stake per match<input name="stake" type="number" defaultValue={100} style={{ width: 90 }} /></label>
            <label className="field">Tokens per window<input name="tokens" type="number" defaultValue={32} style={{ width: 90 }} /></label>
            <label className="field">
              Missed picks
              <select name="policy" defaultValue="favorite">
                <option value="favorite">Auto-pick the favourite</option>
                <option value="loss">Lose the stake</option>
              </select>
            </label>
          </div>
          <div><button className="btn primary">Create</button></div>
        </ActionForm>
      </details>

      <h2>Players</h2>
      <div className="card table-wrap">
        <table>
          <tbody>
            {participants.map((p) => (
              <tr key={p.id} style={{ opacity: p.active ? 1 : 0.5 }}>
                <td>{p.name} {p.bot_strategy && <span className="pill">bot: {p.bot_strategy}</span>} {!p.bot_strategy && !p.pin_hash && <span className="pill amber">no PIN yet</span>}</td>
                <td className="r"><ParticipantButtons id={p.id} active={p.active} bot={!!p.bot_strategy} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <ActionForm action={addParticipantAction}>
          <input name="name" placeholder="Name" required />
          <select name="bot" defaultValue="">
            <option value="">Human player</option>
            <option value="favorites">Bot: always favourites</option>
            <option value="underdogs">Bot: always underdogs</option>
            <option value="draws">Bot: draws / spread tokens evenly</option>
          </select>
          <button className="btn small">Add</button>
        </ActionForm>
      </div>

      <h2>Sync log</h2>
      <div className="card table-wrap">
        <table>
          <tbody>
            {log.map((l) => (
              <tr key={l.id}>
                <td className="small muted" style={{ whiteSpace: 'nowrap' }}><LocalTime iso={l.at.toISOString()} /></td>
                <td className="small">{l.kind}{l.credits_used ? <span className="muted"> ({l.credits_used} cr)</span> : null}</td>
                <td className={`small ${l.ok ? '' : 'neg'}`}>{l.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
