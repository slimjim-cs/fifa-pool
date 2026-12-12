'use client'

import { useState, useTransition } from 'react'
import { dismissReviewAction, participantAction, syncNowAction, type ActionState } from '../actions'

function useAction() {
  const [pending, start] = useTransition()
  const [state, setState] = useState<ActionState>(null)
  const run = (fn: () => Promise<ActionState>) => start(async () => setState(await fn()))
  const msg = state?.error ? <span className="msg error">{state.error}</span> : state?.ok ? <span className="msg ok">{state.ok}</span> : null
  return { pending, run, msg }
}

export function SyncButton() {
  const { pending, run, msg } = useAction()
  return (
    <div className="stack">
      <button className="btn primary" disabled={pending} onClick={() => run(syncNowAction)}>
        {pending ? 'Syncing…' : 'Sync with Odds API now'}
      </button>
      {msg && <div className="small">{msg}</div>}
    </div>
  )
}

export function DismissButton({ id }: { id: number }) {
  const { pending, run, msg } = useAction()
  return (
    <>
      <button className="btn small" disabled={pending} onClick={() => run(() => dismissReviewAction(id))}>Dismiss</button>
      {msg}
    </>
  )
}

export function ParticipantButtons({ id, active, bot }: { id: number; active: boolean; bot: boolean }) {
  const { pending, run, msg } = useAction()
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      {!bot && (
        <button className="btn small" disabled={pending} onClick={() => run(() => participantAction(id, 'reset_pin'))}>Reset PIN</button>
      )}
      <button className="btn small" disabled={pending} onClick={() => run(() => participantAction(id, 'toggle_active'))}>
        {active ? 'Deactivate' : 'Reactivate'}
      </button>
      {msg}
    </span>
  )
}
