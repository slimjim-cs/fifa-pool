import { favourite, underdog, type PickType } from '../odds-math'
import { getStages } from '../tournaments'
import { type Fixture, type Participant, type Tournament, fixtureOdds } from '../types'
import type { EngineCtx } from './context'

/**
 * At kickoff, freeze each fixture of a stage with match picks (the group stage, or every stage for club competitions): its odds stop updating, bots make
 * their picks, and anyone who hasn't picked gets one under the tournament's
 * missed_pick_policy ('favorite' = auto-pick the favourite, 'loss' = lose the stake).
 * This is the fix for "a missed bet scored $0": nobody can sit a match out.
 */
export async function lockStartedFixtures(ctx: EngineCtx, t: Tournament) {
  const due = await ctx.db.query<Fixture>(
    `select * from fixtures where tournament_id = $1 and not locked and kickoff_at <= $2 order by kickoff_at`,
    [t.id, ctx.now],
  )
  if (due.length === 0) return
  const stages = await getStages(ctx.db, t.id)
  const picksOn = new Set(stages.filter((s) => s.has_picks).map((s) => s.seq))
  const participants = await ctx.db.query<Participant>(`select * from participants where active`)

  for (const f of due) {
    await ctx.db.tx(async (tx) => {
      // Re-check inside the transaction so concurrent ticks can't double-process.
      const [row] = await tx.query<Fixture>(`select * from fixtures where id = $1 and not locked for update`, [f.id])
      if (!row) return
      if (picksOn.has(row.stage_seq)) {
        const odds = fixtureOdds(row)
        const picked = new Set(
          (await tx.query<{ participant_id: number }>(`select participant_id from picks where fixture_id = $1`, [row.id])).map(
            (r) => r.participant_id,
          ),
        )
        let auto = 0
        for (const p of participants) {
          if (picked.has(p.id)) continue
          let pick: PickType | null = null
          let source: 'auto' | 'bot' | 'missed'
          if (p.bot_strategy) {
            source = 'bot'
            if (p.bot_strategy === 'draws') pick = 'D'
            else if (odds) pick = p.bot_strategy === 'favorites' ? favourite(odds) : underdog(odds)
            if (!pick) continue
          } else if (t.missed_pick_policy === 'favorite' && odds) {
            source = 'auto'
            pick = favourite(odds)
            auto++
          } else {
            source = 'missed'
            auto++
          }
          await tx.query(
            `insert into picks (fixture_id, participant_id, pick, source, updated_at) values ($1, $2, $3, $4, $5)
             on conflict do nothing`,
            [row.id, p.id, pick, source, ctx.now],
          )
        }
        if (!odds) {
          await tx.query(`update fixtures set needs_review = $2 where id = $1`, [
            row.id,
            'No odds at kickoff: the match is void (nobody wins or loses) unless you enter odds',
          ])
        }
        if (auto) ctx.actions.push(`[t${t.id}] ${row.home_team} v ${row.away_team}: ${auto} missed pick(s) filled`)
      }
      await tx.query(`update fixtures set locked = true where id = $1`, [row.id])
    })
  }
}
