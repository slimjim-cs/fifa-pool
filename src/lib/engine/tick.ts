import type { Db } from '../db'
import type { OddsApi } from '../odds-api'
import type { Tournament } from '../types'
import { type EngineCtx, MINUTE, recordSync } from './context'
import { lockStartedFixtures } from './kickoff'
import { discoverTournaments, resolveKnockouts, syncFixtures, syncOdds, syncScores } from './sync'
import { processWindows } from './windows'

export interface TickOptions {
  db: Db
  api: OddsApi | null
  now?: Date
  /** Ignore the per-step cooldowns (admin "sync now"). Credit-budget guards still apply. */
  force?: boolean
}

/**
 * One pass of everything the pool does on its own. Idempotent and safe to call
 * as often as you like: each step has its own cooldown and credit budget.
 * Called by the scheduled /api/cron and, rate-limited, by ordinary page views.
 */
export async function runTick({ db, api, now = new Date(), force = false }: TickOptions): Promise<string[]> {
  const ctx: EngineCtx = { db, api, now, actions: [] }

  // A lease (not a session lock) so it works through Supabase's transaction pooler.
  const lease = await db.query(
    `update app_state set tick_lease_until = $1 where id = 1 and (tick_lease_until is null or tick_lease_until < $2) returning id`,
    [new Date(now.getTime() + 2 * MINUTE), now],
  )
  if (lease.length === 0) return ['Another sync is already running']

  try {
    await discoverTournaments(ctx, force)
    const tournaments = await db.query<Tournament>(`select * from tournaments where status = 'active' order by id`)
    for (const t of tournaments) {
      const step = async (name: string, fn: () => Promise<unknown>) => {
        try {
          await fn()
        } catch (err) {
          await recordSync(ctx, t.id, name, false, err instanceof Error ? err.message : String(err))
        }
      }
      await step('events', () => syncFixtures(ctx, t, force))
      await step('odds', () => syncOdds(ctx, t, force))
      await step('kickoff', () => lockStartedFixtures(ctx, t))
      await step('scores', () => syncScores(ctx, t, force))
      await step('knockout', () => resolveKnockouts(ctx, t))
      await step('windows', () => processWindows(ctx, t))
    }
  } finally {
    await db.query(`update app_state set tick_lease_until = null, last_tick_at = $1 where id = 1`, [now])
  }
  return ctx.actions.length ? ctx.actions : ['Nothing to do']
}

/** Run a tick if none has run in the last `cooldownMinutes`. Used on page views. */
export async function maybeTick(opts: TickOptions & { cooldownMinutes?: number }) {
  const now = opts.now ?? new Date()
  const [state] = await opts.db.query<{ last_tick_at: Date | null }>(`select last_tick_at from app_state where id = 1`)
  const cooldown = (opts.cooldownMinutes ?? 5) * MINUTE
  if (state?.last_tick_at && now.getTime() - state.last_tick_at.getTime() < cooldown) return null
  return runTick({ ...opts, now })
}
