import type { Db } from '../db'
import type { OddsApi } from '../odds-api'

export interface EngineCtx {
  db: Db
  api: OddsApi | null
  now: Date
  /** Human-readable actions taken this tick (returned by /api/cron). */
  actions: string[]
}

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE

export async function recordSync(
  ctx: EngineCtx,
  tournamentId: number | null,
  kind: string,
  ok: boolean,
  message: string,
  paid = false,
) {
  const credits = paid && ctx.api ? ctx.api.lastCredits() : { used: null, remaining: null }
  await ctx.db.query(
    `insert into sync_log (tournament_id, kind, at, ok, credits_used, credits_remaining, message)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [tournamentId, kind, ctx.now, ok, credits.used, credits.remaining, message],
  )
  ctx.actions.push(`${ok ? '' : 'FAILED '}${kind}${tournamentId ? ` [t${tournamentId}]` : ''}: ${message}`)
}

/** Time of the most recent sync of this kind (successful only, unless anyOutcome). */
export async function lastSync(ctx: EngineCtx, tournamentId: number | null, kind: string, anyOutcome = false) {
  const rows = await ctx.db.query<{ at: Date }>(
    `select at from sync_log
     where kind = $1 and tournament_id is not distinct from $2 ${anyOutcome ? '' : 'and ok'}
     order by at desc limit 1`,
    [kind, tournamentId],
  )
  return rows[0]?.at ?? null
}

/** Latest known Odds API credit balance (null if never called). */
export async function creditsRemaining(db: Db): Promise<number | null> {
  const rows = await db.query<{ credits_remaining: number }>(
    `select credits_remaining from sync_log where credits_remaining is not null order by at desc, id desc limit 1`,
  )
  return rows[0]?.credits_remaining ?? null
}

export const since = (ctx: EngineCtx, d: Date | null) => (d ? ctx.now.getTime() - d.getTime() : Infinity)
