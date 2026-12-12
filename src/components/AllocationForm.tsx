'use client'

import { useMemo, useState, useTransition } from 'react'
import { allocateAction } from '@/app/actions'

export interface TeamOdds {
  team: string
  flag: string
  odds: number
  source: string
}

export default function AllocationForm({
  tournamentId,
  stageSeq,
  teams,
  total,
  initial,
}: {
  tournamentId: number
  stageSeq: number
  teams: TeamOdds[]
  total: number
  initial: Record<string, number>
}) {
  const [alloc, setAlloc] = useState<Record<string, number>>(initial)
  const [saved, setSaved] = useState<Record<string, number>>(initial)
  const [msg, setMsg] = useState<{ ok?: string; error?: string } | null>(null)
  const [pending, start] = useTransition()
  const used = Object.values(alloc).reduce((s, v) => s + v, 0)
  const left = total - used
  const dirty = JSON.stringify(alloc) !== JSON.stringify(saved)
  const implied = useMemo(() => {
    const sum = teams.reduce((s, t) => s + 1 / t.odds, 0)
    return new Map(teams.map((t) => [t.team, 1 / t.odds / sum]))
  }, [teams])

  const set = (team: string, value: number) => {
    const others = used - (alloc[team] ?? 0)
    const v = Math.max(0, Math.min(total - others, Math.floor(value) || 0))
    setAlloc((a) => {
      const next = { ...a }
      if (v === 0) delete next[team]
      else next[team] = v
      return next
    })
    setMsg(null)
  }

  const save = () =>
    start(async () => {
      const res = await allocateAction(tournamentId, stageSeq, Object.entries(alloc).map(([team, tokens]) => ({ team, tokens })))
      if (res?.error) setMsg({ error: res.error })
      else {
        setSaved(alloc)
        setMsg({ ok: left === 0 ? 'Saved. You can change it until the window closes.' : `Saved. ${left} token(s) still unplaced.` })
      }
    })

  return (
    <div>
      <div className="card tight">
        <div className="alloc-row muted small" style={{ paddingTop: 0 }}>
          <span>Team</span>
          <span className="r">Odds</span>
          <span>Tokens</span>
          <span className="r">If they win</span>
        </div>
        {teams.map((t) => {
          const n = alloc[t.team] ?? 0
          return (
            <div className="alloc-row" key={t.team}>
              <span>
                {t.flag} {t.team}{' '}
                <span className="muted small" title="Chance of winning implied by the odds">{((implied.get(t.team) ?? 0) * 100).toFixed(1)}%</span>
                {t.source === 'model' && <span className="pill" title="No bookmaker price: estimated from match odds"> est.</span>}
              </span>
              <span className="num r">{t.odds.toFixed(2)}</span>
              <span className="stepper">
                <button type="button" onClick={() => set(t.team, n - 1)} disabled={n === 0} aria-label={`Remove a token from ${t.team}`}>−</button>
                <input inputMode="numeric" value={n || ''} placeholder="0" onChange={(e) => set(t.team, Number(e.target.value))} aria-label={`Tokens on ${t.team}`} />
                <button type="button" onClick={() => set(t.team, n + 1)} disabled={left === 0} aria-label={`Add a token to ${t.team}`}>+</button>
              </span>
              <span className={`num r ${n ? 'pos' : 'muted'}`}>{n ? (n * t.odds).toFixed(0) : '–'}</span>
            </div>
          )
        })}
      </div>
      <div className="sticky-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1 }}>
          <span className="num"><b>{left}</b> / {total} left</span>
          <span className="meter"><span style={{ width: `${(used / total) * 100}%` }} /></span>
          {msg?.error && <span className="msg error">{msg.error}</span>}
          {msg?.ok && !dirty && <span className="msg ok">{msg.ok}</span>}
        </div>
        <button className="btn primary" onClick={save} disabled={pending || !dirty}>
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}
