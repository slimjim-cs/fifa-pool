import type { Db } from './db'
import type { PickType } from './odds-math'
import type { Tournament } from './types'

export class UserError extends Error {}

const PICKS: PickType[] = ['H', 'D', 'A', 'HD', 'AD']

/** Save or change a match pick (stages with has_picks). Only allowed before kickoff. */
export async function savePick(db: Db, participantId: number, fixtureId: number, pick: string, now = new Date()) {
  if (!PICKS.includes(pick as PickType)) throw new UserError('Invalid pick')
  const rows = await db.query(
    `insert into picks (fixture_id, participant_id, pick, source, updated_at)
     select f.id, $2, $3, 'manual', $4
     from fixtures f join stages s on s.tournament_id = f.tournament_id and s.seq = f.stage_seq
     where f.id = $1 and not f.locked and f.kickoff_at > $4 and s.has_picks
     on conflict (fixture_id, participant_id)
       do update set pick = excluded.pick, source = 'manual', updated_at = excluded.updated_at
     returning fixture_id`,
    [fixtureId, participantId, pick, now],
  )
  if (rows.length === 0) throw new UserError('This match has already kicked off')
}

/**
 * Replace a player's token allocation for an open window. Tokens can be moved
 * freely until the window closes; anything unspent at close goes on the favourite
 * (or is forfeited, depending on the tournament's policy).
 */
export async function saveAllocations(
  db: Db,
  participantId: number,
  tournamentId: number,
  stageSeq: number,
  allocations: { team: string; tokens: number }[],
  now = new Date(),
) {
  const clean = allocations.filter((a) => a.tokens !== 0)
  if (clean.some((a) => !Number.isInteger(a.tokens) || a.tokens < 0)) throw new UserError('Tokens must be whole numbers')
  const total = clean.reduce((s, a) => s + a.tokens, 0)
  await db.tx(async (tx) => {
    const [t] = await tx.query<Tournament>(`select * from tournaments where id = $1`, [tournamentId])
    const [stage] = await tx.query(
      `select * from stages where tournament_id = $1 and seq = $2 and window_status = 'open'
         and (window_closes_at is null or window_closes_at > $3)
         and not exists (select 1 from fixtures where tournament_id = $1 and stage_seq = $2 and kickoff_at <= $3)
       for update`,
      [tournamentId, stageSeq, now],
    )
    if (!t || !stage) throw new UserError('This window is closed')
    if (total > t.tokens_per_window) throw new UserError(`You only have ${t.tokens_per_window} tokens`)
    const valid = new Set(
      (await tx.query<{ team: string }>(`select team from window_odds where tournament_id = $1 and stage_seq = $2`, [tournamentId, stageSeq])).map(
        (r) => r.team,
      ),
    )
    const bad = clean.find((a) => !valid.has(a.team))
    if (bad) throw new UserError(`${bad.team} can't be picked in this window`)
    await tx.query(
      `delete from allocations where tournament_id = $1 and stage_seq = $2 and participant_id = $3 and source = 'manual'`,
      [tournamentId, stageSeq, participantId],
    )
    for (const a of clean) {
      await tx.query(
        `insert into allocations (tournament_id, stage_seq, participant_id, team, tokens, source, updated_at)
         values ($1, $2, $3, $4, $5, 'manual', $6)`,
        [tournamentId, stageSeq, participantId, a.team, a.tokens, now],
      )
    }
  })
}

/**
 * Admin: the teams that skip early rounds (the Champions League top 8 go straight to
 * the Round of 16). They're needed before the first champion window can open, since
 * they're still in the competition but don't appear in the play-off fixtures.
 */
export async function setExtraTeams(db: Db, tournamentId: number, teams: string[]) {
  const clean = [...new Set(teams.map((t) => t.trim()).filter(Boolean))]
  await db.tx(async (tx) => {
    const stages = await tx.query<{ byes: number; has_window: boolean; window_status: string }>(
      `select byes, has_window, window_status from stages where tournament_id = $1 for update`,
      [tournamentId],
    )
    const needed = stages.reduce((n, s) => n + s.byes, 0)
    if (needed === 0) throw new UserError('This tournament has no byes')
    if (clean.length !== needed) throw new UserError(`Choose exactly ${needed} teams (you chose ${clean.length})`)
    if (stages.some((s) => s.has_window && (s.window_status === 'open' || s.window_status === 'closed'))) {
      throw new UserError('A champion window has already opened, so the teams with byes can no longer change')
    }
    await tx.query(`update tournaments set extra_teams = $2 where id = $1`, [tournamentId, clean])
  })
}
