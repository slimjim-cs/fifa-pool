'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { useActionState, useEffect, useState, type ReactNode } from 'react'
import type { ActionState } from '@/app/actions'

export function NavLinks({ links }: { links: { href: string; label: string }[] }) {
  const path = usePathname()
  const t = useSearchParams().get('t')
  return (
    <div className="nav-links">
      {links.map((l) => (
        <Link key={l.href} href={t && l.href !== '/admin' ? `${l.href}?t=${t}` : l.href} className={`nav-link ${path === l.href ? 'active' : ''}`}>
          {l.label}
        </Link>
      ))}
    </div>
  )
}

const fmtTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const fmtFull = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** Renders a timestamp in the viewer's own time zone (the server only knows UTC). */
export function LocalTime({ iso, format = 'full' }: { iso: string; format?: 'time' | 'day' | 'full' }) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    const d = new Date(iso)
    setText((format === 'time' ? fmtTime : format === 'day' ? fmtDay : fmtFull).format(d))
  }, [iso, format])
  return <time dateTime={iso}>{text ?? ' '}</time>
}

export function relative(ms: number): string {
  const abs = Math.abs(ms)
  const m = Math.round(abs / 60_000)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

export function Countdown({ iso, prefix = 'in ' }: { iso: string; prefix?: string }) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  if (now === null) return <span>&nbsp;</span>
  const ms = new Date(iso).getTime() - now
  return <span>{ms > 0 ? `${prefix}${relative(ms)}` : 'now'}</span>
}

/** A <form> bound to a server action, with an inline success/error message. */
export function ActionForm({
  action,
  children,
  className = 'form',
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>
  children: ReactNode
  className?: string
}) {
  const [state, formAction, pending] = useActionState(action, null)
  return (
    <form action={formAction} className={className}>
      <fieldset disabled={pending} style={{ display: 'contents' }}>
        {children}
      </fieldset>
      {state?.error && <span className="msg error">{state.error}</span>}
      {state?.ok && <span className="msg ok">{state.ok}</span>}
    </form>
  )
}
