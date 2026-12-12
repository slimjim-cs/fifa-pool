import { championProbabilities, probabilityToOdds, type RatedMatch } from '../champion-model'
import { consensusOutright } from '../odds-math'
import { sameTeam } from '../teams'
import { tieProbability, tiesOf } from '../ties'
import { getFixtures, getStages } from '../tournaments'
import { type Fixture, type Participant, type Stage, type Tournament, type WindowOdds, fixtureOdds } from '../types'
import { type EngineCtx, recordSync } from './context'
import { feederStage } from './stages'

/**
 * Champion-token windows. One window opens before each stage with has_window:
 *
 *   pending --(teams known)--> open --(first kickoff of the stage)--> closed
 *
 * "Teams known" is satisfied by EITHER of two independent signals, so a slow
 * or missing scores feed can't stall the tournament (the 2026 bug):
 *   a) every fixture of the stage is listed (match_count of them), or
 *   b) every match of the previous knockout round has a winner.
 *
 * The state is recomputed from the fixtures on every tick, so it self-heals:
 * nothing depends on a one-off trigger firing at the right moment.
 */

export function eligibleTeams(stage: Stage, stages: Stage[], fixtures: Fixture[], extraTeams: string[] = []): string[] | null {
  // Teams with a bye that join after this stage are still alive and can get tokens
  // (the Champions League top 8 skip the play-offs). They come from the admin.
  const byesFrom = (seq: number) => stages.filter((s) => s.seq >= seq).reduce((n, s) => n + (s.byes ?? 0), 0)
  const withByes = (teams: string[], needed: number): string[] | null => {
    if (needed === 0) return teams
    const extra = extraTeams.filter((x) => !teams.some((y) => sameTeam(x, y)))
    return extra.length >= needed ? [...teams, ...extra] : null
  }

  const own = fixtures.filter((f) => f.stage_seq === stage.seq)
  if (own.length === stage.match_count) {
    return withByes([...new Set(own.flatMap((f) => [f.home_team, f.away_team]))], byesFrom(stage.seq + 1))
  }
  const feeder = feederStage(stages, stage.seq)
  if (stage.kind === 'knockout' && feeder && feeder.kind === 'knockout') {
    // One winner per tie, stored on the deciding leg.
    const prev = fixtures.filter((f) => f.stage_seq === feeder.seq)
    const ties = feeder.match_count / (feeder.legs ?? 1)
    const winners = prev.filter((f) => f.completed && f.winner).map((f) => f.winner!)
    if (prev.length === feeder.match_count && winners.length === ties) {
      return withByes(winners, byesFrom(stage.seq))
    }
  }
  return null
}

function firstKickoff(stage: Stage, fixtures: Fixture[]): Date | null {
  const times = fixtures.filter((f) => f.stage_seq === stage.seq).map((f) => f.kickoff_at.getTime())
  return times.length ? new Date(Math.min(...times)) : null
}

/** Champion odds for the eligible teams: outright market first, model for any gaps. */
export async function buildWindowOdds(
  ctx: EngineCtx,
  t: Tournament,
  stage: Stage,
  stages: Stage[],
  fixtures: Fixture[],
  teams: string[],
): Promise<Omit<WindowOdds, 'tournament_id' | 'stage_seq'>[]> {
  const out = new Map<string, { decimal_odds: number; source: 'outright' | 'model' }>()

  if (t.outright_key && ctx.api) {
    try {
      const events = await ctx.api.outrights(t.outright_key)
      const prices = consensusOutright(events.flatMap((e) => e.bookmakers))
      for (const team of teams) {
        const hit = [...prices].find(([name]) => sameTeam(name, team))
        if (hit) out.set(team, { decimal_odds: hit[1], source: 'outright' })
      }
      await recordSync(ctx, t.id, 'outrights', true, `${out.size}/${teams.length} teams priced for ${stage.name}`, true)
    } catch (err) {
      await recordSync(ctx, t.id, 'outrights', false, String(err), true)
    }
  }

  const missing = teams.filter((x) => !out.has(x))
  if (missing.length > 0) {
    const ratingMatches: RatedMatch[] = fixtures.flatMap((f) => {
      const odds = fixtureOdds(f)
      return odds ? [{ home: f.home_team, away: f.away_team, odds }] : []
    })
    let probs: Map<string, number>
    if (stage.kind === 'group') {
      const next = stages.find((s) => s.seq > stage.seq && s.kind === 'knockout')
      probs = championProbabilities({
        kind: 'groups',
        ratingMatches,
        groupMatches: fixtures
          .filter((f) => f.stage_seq === stage.seq)
          .map((f) => ({ home: f.home_team, away: f.away_team, odds: fixtureOdds(f), result: f.completed ? f.result : null })),
        qualifiers: (next?.match_count ?? 8) * 2,
      })
    } else {
      const own = fixtures.filter((f) => f.stage_seq === stage.seq)
      const legs = stage.legs ?? 1
      probs = championProbabilities({
        kind: 'knockout',
        ratingMatches,
        teams,
        pairings:
          own.length !== stage.match_count
            ? undefined
            : legs === 1
              ? own.map((f) => ({ home: f.home_team, away: f.away_team, odds: fixtureOdds(f) }))
              : tiesOf(own).map((tie) => ({ home: tie.teams[0], away: tie.teams[1], odds: null, p: tieProbability(tie, legs) })),
      })
    }
    for (const team of missing) out.set(team, { decimal_odds: probabilityToOdds(probs.get(team) ?? 0), source: 'model' })
  }

  return teams.map((team) => ({ team, ...out.get(team)! }))
}

export async function processWindows(ctx: EngineCtx, t: Tournament) {
  if (t.status !== 'active') return
  const stages = await getStages(ctx.db, t.id)
  const fixtures = await getFixtures(ctx.db, t.id)

  for (const stage of stages.filter((s) => s.has_window)) {
    if (stage.window_status === 'pending') {
      const teams = eligibleTeams(stage, stages, fixtures, t.extra_teams ?? [])
      if (!teams) {
        const started = firstKickoff(stage, fixtures)
        if (started && started <= ctx.now) {
          const needsByes = stages.some((s) => s.seq > stage.seq && s.byes > 0) && (t.extra_teams ?? []).length === 0
          const note = needsByes ? 'The teams with byes weren’t entered before the first kickoff' : 'Line-up wasn’t known before the first kickoff'
          await ctx.db.query(
            `update stages set window_status = 'skipped', window_note = $3 where tournament_id = $1 and seq = $2 and window_status = 'pending'`,
            [t.id, stage.seq, note],
          )
          ctx.actions.push(`[t${t.id}] ${stage.name} window skipped (${note})`)
        }
        continue
      }
      const closes = firstKickoff(stage, fixtures)
      if (closes && closes <= ctx.now) {
        await ctx.db.query(
          `update stages set window_status = 'skipped', window_note = $3 where tournament_id = $1 and seq = $2`,
          [t.id, stage.seq, 'Teams were only confirmed after the first kickoff'],
        )
        ctx.actions.push(`[t${t.id}] ${stage.name} window skipped (teams known too late)`)
        continue
      }
      const odds = await buildWindowOdds(ctx, t, stage, stages, fixtures, teams)
      await openWindow(ctx, t, stage, closes, odds)
      stage.window_status = 'open'
      stage.window_closes_at = closes
    }

    if (stage.window_status === 'open') {
      const kickoff = firstKickoff(stage, fixtures)
      const closes =
        kickoff && (!stage.window_closes_at || kickoff < stage.window_closes_at) ? kickoff : stage.window_closes_at
      if (closes && stage.window_closes_at?.getTime() !== closes.getTime()) {
        await ctx.db.query(`update stages set window_closes_at = $3 where tournament_id = $1 and seq = $2`, [t.id, stage.seq, closes])
      }
      if (closes && closes <= ctx.now) await closeWindow(ctx, t, stage)
    }
  }
}

async function openWindow(
  ctx: EngineCtx,
  t: Tournament,
  stage: Stage,
  closes: Date | null,
  odds: Omit<WindowOdds, 'tournament_id' | 'stage_seq'>[],
) {
  await ctx.db.tx(async (tx) => {
    // Earlier windows that never opened can't open any more.
    await tx.query(
      `update stages set window_status = 'skipped', window_note = 'A later window opened first'
       where tournament_id = $1 and seq < $2 and has_window and window_status = 'pending'`,
      [t.id, stage.seq],
    )
    const [s] = await tx.query(
      `update stages set window_status = 'open', window_opened_at = $3, window_closes_at = $4, window_note = $5
       where tournament_id = $1 and seq = $2 and window_status = 'pending' returning seq`,
      [t.id, stage.seq, ctx.now, closes, summarizeSources(odds)],
    )
    if (!s) return // another tick got here first
    await tx.query(`delete from window_odds where tournament_id = $1 and stage_seq = $2`, [t.id, stage.seq])
    for (const o of odds) {
      await tx.query(
        `insert into window_odds (tournament_id, stage_seq, team, decimal_odds, source) values ($1, $2, $3, $4, $5)`,
        [t.id, stage.seq, o.team, o.decimal_odds, o.source],
      )
    }
    const bots = await tx.query<Participant>(`select * from participants where active and bot_strategy is not null`)
    for (const bot of bots) {
      for (const a of botAllocation(bot.bot_strategy!, odds, t.tokens_per_window)) {
        await tx.query(
          `insert into allocations (tournament_id, stage_seq, participant_id, team, tokens, source, updated_at)
           values ($1, $2, $3, $4, $5, 'bot', $6)`,
          [t.id, stage.seq, bot.id, a.team, a.tokens, ctx.now],
        )
      }
    }
  })
  ctx.actions.push(`[t${t.id}] ${stage.name} window opened (${odds.length} teams)`)
}

function summarizeSources(odds: { source: string }[]) {
  const model = odds.filter((o) => o.source === 'model').length
  if (model === 0) return 'Odds: bookmaker outright market'
  if (model === odds.length) return 'Odds: estimated from match odds (no outright market available)'
  return `Odds: bookmaker outright market (${model} teams estimated from match odds)`
}

/** Bots: favourites = all-in on the favourite; underdogs = all-in on the longest shot; draws = spread evenly. */
export function botAllocation(strategy: string, odds: { team: string; decimal_odds: number }[], tokens: number) {
  const sorted = [...odds].sort((a, b) => a.decimal_odds - b.decimal_odds)
  if (sorted.length === 0) return []
  if (strategy === 'favorites') return [{ team: sorted[0].team, tokens }]
  if (strategy === 'underdogs') return [{ team: sorted[sorted.length - 1].team, tokens }]
  const base = Math.floor(tokens / sorted.length)
  const extra = tokens - base * sorted.length
  return sorted.map((o, i) => ({ team: o.team, tokens: base + (i < extra ? 1 : 0) })).filter((a) => a.tokens > 0)
}

async function closeWindow(ctx: EngineCtx, t: Tournament, stage: Stage) {
  await ctx.db.tx(async (tx) => {
    const [s] = await tx.query(
      `update stages set window_status = 'closed' where tournament_id = $1 and seq = $2 and window_status = 'open' returning seq`,
      [t.id, stage.seq],
    )
    if (!s) return
    if (t.missed_pick_policy !== 'favorite') return
    const [fav] = await tx.query<{ team: string }>(
      `select team from window_odds where tournament_id = $1 and stage_seq = $2 order by decimal_odds, team limit 1`,
      [t.id, stage.seq],
    )
    if (!fav) return
    const unspent = await tx.query<{ id: number; unspent: number }>(
      `select p.id, $3::int - coalesce(sum(a.tokens), 0)::int as unspent
       from participants p
       left join allocations a on a.participant_id = p.id and a.tournament_id = $1 and a.stage_seq = $2
       where p.active and p.bot_strategy is null
       group by p.id`,
      [t.id, stage.seq, t.tokens_per_window],
    )
    let filled = 0
    for (const u of unspent.filter((x) => x.unspent > 0)) {
      await tx.query(
        `insert into allocations (tournament_id, stage_seq, participant_id, team, tokens, source, updated_at)
         values ($1, $2, $3, $4, $5, 'auto', $6)`,
        [t.id, stage.seq, u.id, fav.team, u.unspent, ctx.now],
      )
      filled++
    }
    ctx.actions.push(`[t${t.id}] ${stage.name} window closed; ${filled} player(s) had unspent tokens put on ${fav.team}`)
  })
}
