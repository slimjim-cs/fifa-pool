'use client'

import { useState, useTransition } from 'react'
import { pickAction } from '@/app/actions'
import { Countdown, LocalTime } from './client'

export interface MatchCardData {
  id: number
  home: string
  away: string
  homeFlag: string
  awayFlag: string
  kickoff: string
  odds: { H: number; D: number; A: number; HD: number; AD: number } | null
  probs: { H: number; D: number; A: number } | null
  locked: boolean
  completed: boolean
  score: string | null
  result: 'H' | 'D' | 'A' | null
  myPick: string | null
  mySource: string | null
  myProfit: number | null
  others: { name: string; pick: string | null; source: string }[]
  review: string | null
  stake: number
}

const LABEL = (d: MatchCardData): Record<string, string> => ({ H: d.home, D: 'Draw', A: d.away, HD: `${d.home} or draw`, AD: `${d.away} or draw` })
const SHORT = (d: MatchCardData): Record<string, string> => ({ H: d.home, D: 'Draw', A: d.away, HD: '1X', AD: 'X2' })

const wins = (pick: string, result: string) => pick === result || (pick === 'HD' && result !== 'A') || (pick === 'AD' && result !== 'H')

export default function MatchCard({ d, canPick }: { d: MatchCardData; canPick: boolean }) {
  const [pick, setPick] = useState(d.myPick)
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const open = !d.locked && new Date(d.kickoff).getTime() > Date.now()
  const labels = LABEL(d)

  const choose = (p: string) => {
    if (!canPick || !open) return
    const prev = pick
    setPick(p)
    setError(null)
    start(async () => {
      const res = await pickAction(d.id, p)
      if (res?.error) {
        setPick(prev)
        setError(res.error)
      }
    })
  }

  return (
    <div className={`match ${open && canPick && !pick ? 'needs' : ''}`}>
      <div className="match-top">
        <span>
          <LocalTime iso={d.kickoff} format="time" />
          {open && <> · <Countdown iso={d.kickoff} /></>}
        </span>
        <span>
          {open && canPick && !pick && <span className="pill amber">needs pick</span>}
          {d.locked && !d.completed && <span className="pill blue">in play / awaiting result</span>}
          {d.completed && <span className="pill">full time</span>}
        </span>
      </div>
      <div className="teams">
        <span className="home">{d.home} {d.homeFlag}</span>
        <span className="score">{d.score ?? 'v'}</span>
        <span>{d.awayFlag} {d.away}</span>
      </div>
      {d.probs && (
        <div className="probbar" title={`${d.home} ${(d.probs.H * 100).toFixed(0)}% · Draw ${(d.probs.D * 100).toFixed(0)}% · ${d.away} ${(d.probs.A * 100).toFixed(0)}%`}>
          <span style={{ width: `${d.probs.H * 100}%` }} />
          <span style={{ width: `${d.probs.D * 100}%` }} />
          <span style={{ width: `${d.probs.A * 100}%` }} />
        </div>
      )}
      {d.odds ? (
        <div className="picks">
          {(['H', 'D', 'A', 'HD', 'AD'] as const).map((k) => {
            const selected = pick === k
            const won = d.result ? wins(k, d.result) : false
            return (
              <button
                key={k}
                className={`pick ${selected ? 'selected' : ''} ${d.result ? (won ? 'won' : 'lost') : ''}`}
                disabled={!canPick || !open || pending}
                onClick={() => choose(k)}
                title={`${labels[k]}: win $${(d.stake * (d.odds![k] - 1)).toFixed(0)} on a $${d.stake} stake`}
              >
                <span className="lbl">{SHORT(d)[k]}</span>
                <span className="odds">{d.odds![k].toFixed(2)}</span>
                <span className="win">+${(d.stake * (d.odds![k] - 1)).toFixed(0)}</span>
              </button>
            )
          })}
        </div>
      ) : (
        <p className="muted small">Odds not available yet. They usually appear a few days before kickoff.</p>
      )}
      <div className="match-foot">
        <span>
          {error && <span className="msg error">{error}</span>}
          {!error && d.mySource && d.mySource !== 'manual' && (
            <span className="muted">Auto-pick: {pick ? labels[pick] : 'none (stake lost)'}</span>
          )}
          {!error && d.myProfit !== null && (
            <span className={d.myProfit >= 0 ? 'pos' : 'neg'}> {d.myProfit >= 0 ? `Won +$${d.myProfit.toFixed(0)}` : `Lost $${Math.abs(d.myProfit).toFixed(0)}`}</span>
          )}
          {d.review && <span className="pill amber" title={d.review}>admin check</span>}
        </span>
        {d.locked && d.others.length > 0 && (
          <span className="others">
            {d.others.map((o) => (
              <span key={o.name} className={`pill ${d.result && o.pick ? (wins(o.pick, d.result) ? 'green' : 'red') : ''}`} title={o.source !== 'manual' ? `${o.source} pick` : undefined}>
                {o.name}: {o.pick ? SHORT(d)[o.pick] : 'missed'}{o.source === 'auto' || o.source === 'missed' ? '*' : ''}
              </span>
            ))}
          </span>
        )}
      </div>
    </div>
  )
}
