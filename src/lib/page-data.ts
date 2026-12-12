import 'server-only'
import { getDb } from './db'
import { currentTournament, getFixtures, getStages } from './tournaments'

export type SearchParams = Promise<Record<string, string | string[] | undefined>>

/** Tournament selected by ?t=<id>, else the current one, with its stages and fixtures. */
export async function loadTournament(searchParams?: SearchParams) {
  const db = await getDb()
  const sp = searchParams ? await searchParams : {}
  const id = Number(sp.t) || null
  const t = await currentTournament(db, id)
  if (!t) return { db, t: null, stages: [], fixtures: [], sp } as const
  const [stages, fixtures] = await Promise.all([getStages(db, t.id), getFixtures(db, t.id)])
  return { db, t, stages, fixtures, sp } as const
}

export function money(n: number, signed = true) {
  const s = Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 0 })
  return `${n < 0 ? '−' : signed && n > 0 ? '+' : ''}$${s}`
}

export function pts(n: number) {
  return n.toLocaleString(undefined, { maximumFractionDigits: 0 })
}
