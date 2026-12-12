import { UPCOMING } from '../calendar'
import { COMPETITIONS } from '../formats'
import type { ApiEvent, ApiScore } from '../odds-api'
import { consensusH2h, resultFromScore } from '../odds-math'
import { isPlaceholderTeam, sameTeam } from '../teams'
import { aggregate, aggregateOutcome, decidingLeg, tiesOf } from '../ties'
import { createTournament, getFixtures, getStages } from '../tournaments'
import type { Fixture, Tournament } from '../types'
import { type EngineCtx, HOUR, MINUTE, creditsRemaining, lastSync, recordSync, since } from './context'
import { assignStages } from './stages'
import { env } from '../env'

const DAY = 24 * HOUR

// ── Tunables (credit budget) ────────────────────────────────────────────
const EVENTS_EVERY = 30 * MINUTE // free
const ODDS_EVERY = 12 * HOUR // routine refresh while matches are within ODDS_HORIZON
const ODDS_HORIZON = 5 * DAY
const ODDS_PRE_KICKOFF = 3 * HOUR // refresh again shortly before kickoff...
const ODDS_PRE_KICKOFF_MAX_AGE = 90 * MINUTE // ...if the odds are older than this
const SCORES_AFTER_KICKOFF = 110 * MINUTE // a match is ~105 min incl. half-time
const SCORES_EVERY = 20 * MINUTE
const LOW_CREDITS = 40
const CLUB_CREATE_AHEAD = 45 * DAY // club pools appear this long before their calendar start

function findFixture(fixtures: Fixture[], e: { id: string; home_team: string; away_team: string; commence_time: string }) {
  const byId = fixtures.find((f) => f.api_id === e.id)
  if (byId) return byId
  // Same pairing within 3 days = same match (the API occasionally re-issues event ids).
  const t = new Date(e.commence_time).getTime()
  return fixtures.find(
    (f) =>
      !f.completed &&
      Math.abs(f.kickoff_at.getTime() - t) < 3 * DAY &&
      ((sameTeam(f.home_team, e.home_team) && sameTeam(f.away_team, e.away_team)) ||
        (sameTeam(f.home_team, e.away_team) && sameTeam(f.away_team, e.home_team))),
  )
}

/** Insert/update fixtures from API events, then re-assign stages by kickoff order. */
export async function upsertEvents(ctx: EngineCtx, t: Tournament, events: ApiEvent[]) {
  const fixtures = await getFixtures(ctx.db, t.id)
  let added = 0
  let changed = 0
  const known = new Set(t.known_teams ?? [])
  const knownBefore = known.size
  for (const e of events) {
    if (isPlaceholderTeam(e.home_team) || isPlaceholderTeam(e.away_team)) continue
    known.add(e.home_team)
    known.add(e.away_team)
    const kickoff = new Date(e.commence_time)
    // Matches before the pool's start (e.g. the Champions League league phase) aren't part of it.
    if (t.starts_after && kickoff < t.starts_after) continue
    const existing = findFixture(fixtures, e)
    if (!existing) {
      const [row] = await ctx.db.query<Fixture>(
        `insert into fixtures (tournament_id, api_id, home_team, away_team, kickoff_at)
         values ($1, $2, $3, $4, $5) returning *`,
        [t.id, e.id, e.home_team, e.away_team, kickoff],
      )
      fixtures.push(row)
      added++
    } else if (
      !existing.locked &&
      (existing.api_id !== e.id || existing.kickoff_at.getTime() !== kickoff.getTime() ||
        existing.home_team !== e.home_team || existing.away_team !== e.away_team)
    ) {
      await ctx.db.query(
        `update fixtures set api_id = $2, kickoff_at = $3, home_team = $4, away_team = $5 where id = $1`,
        [existing.id, e.id, kickoff, e.home_team, e.away_team],
      )
      Object.assign(existing, { api_id: e.id, kickoff_at: kickoff, home_team: e.home_team, away_team: e.away_team })
      changed++
    }
  }

  if (known.size > knownBefore) {
    t.known_teams = [...known].sort()
    await ctx.db.query(`update tournaments set known_teams = $2 where id = $1`, [t.id, t.known_teams])
  }

  const stages = await getStages(ctx.db, t.id)
  const assignment = assignStages(fixtures, stages)
  let moved = 0
  for (const f of fixtures) {
    const seq = assignment.get(f.id)
    if (seq !== undefined && seq !== f.stage_seq) {
      await ctx.db.query(`update fixtures set stage_seq = $2 where id = $1`, [f.id, seq])
      moved++
    }
  }
  return { added, changed, moved }
}

export async function syncFixtures(ctx: EngineCtx, t: Tournament, force = false) {
  if (!ctx.api) return
  if (!force && since(ctx, await lastSync(ctx, t.id, 'events', true)) < EVENTS_EVERY) return
  try {
    const events = await ctx.api.events(t.sport_key)
    const r = await upsertEvents(ctx, t, events)
    await recordSync(ctx, t.id, 'events', true, `${events.length} events, ${r.added} new, ${r.changed} updated, ${r.moved} re-staged`)
  } catch (err) {
    await recordSync(ctx, t.id, 'events', false, String(err))
  }
}

export async function syncOdds(ctx: EngineCtx, t: Tournament, force = false) {
  if (!ctx.api) return
  const fixtures = await getFixtures(ctx.db, t.id)
  const now = ctx.now.getTime()
  const upcoming = fixtures.filter((f) => !f.locked && f.kickoff_at.getTime() > now && f.kickoff_at.getTime() - now <= ODDS_HORIZON)
  if (upcoming.length === 0 && !force) return

  const last = await lastSync(ctx, t.id, 'odds')
  const lastAttempt = await lastSync(ctx, t.id, 'odds', true)
  const soon = upcoming.some(
    (f) =>
      f.kickoff_at.getTime() - now <= ODDS_PRE_KICKOFF &&
      (!f.odds_updated_at || now - f.odds_updated_at.getTime() > ODDS_PRE_KICKOFF_MAX_AGE),
  )
  const unpriced = upcoming.some((f) => f.odds_home == null) && since(ctx, lastAttempt) > 3 * HOUR
  const stale = since(ctx, last) > ODDS_EVERY
  const credits = await creditsRemaining(ctx.db)
  const low = credits !== null && credits < LOW_CREDITS
  const due = force || soon || (!low && (unpriced || stale))
  if (!due || since(ctx, lastAttempt) < 10 * MINUTE) return
  if (credits !== null && credits <= 1) {
    await recordSync(ctx, t.id, 'odds', false, 'Out of Odds API credits; odds not refreshed')
    return
  }

  try {
    const events = await ctx.api.h2h(t.sport_key)
    let updated = 0
    for (const e of events) {
      const f = findFixture(fixtures, e)
      if (!f || f.locked || f.kickoff_at.getTime() <= now) continue
      const odds = consensusH2h(e.bookmakers, f.home_team, f.away_team)
      if (!odds) continue
      await ctx.db.query(
        `update fixtures set odds_home = $2, odds_draw = $3, odds_away = $4, odds_books = $5, odds_updated_at = $6
         where id = $1 and not locked`,
        [f.id, odds.home, odds.draw, odds.away, odds.books, ctx.now],
      )
      updated++
    }
    await recordSync(ctx, t.id, 'odds', true, `odds for ${updated} fixtures`, true)
  } catch (err) {
    await recordSync(ctx, t.id, 'odds', false, String(err), true)
  }
}

function scoreFor(entry: ApiScore, team: string): number | null {
  const s = entry.scores?.find((x) => sameTeam(x.name, team))
  if (!s) return null
  const n = parseInt(s.score, 10)
  return Number.isFinite(n) ? n : null
}

export async function syncScores(ctx: EngineCtx, t: Tournament, force = false) {
  if (!ctx.api) return
  const fixtures = await getFixtures(ctx.db, t.id)
  const now = ctx.now.getTime()
  const pending = fixtures.filter((f) => !f.completed && !f.manual && now - f.kickoff_at.getTime() >= SCORES_AFTER_KICKOFF)
  if (pending.length === 0 && !force) return
  const flagStale = async (list: Fixture[]) => {
    for (const f of list) {
      if (now - f.kickoff_at.getTime() > 3 * DAY - HOUR) {
        await setReview(ctx, f.id, 'No result from the API within 3 days — enter it manually')
      }
    }
  }

  const credits = await creditsRemaining(ctx.db)
  let every = credits !== null && credits < LOW_CREDITS ? 3 * SCORES_EVERY : SCORES_EVERY
  // Back off while the feed keeps failing so an outage doesn't burn the credit budget.
  const recent = await ctx.db.query<{ ok: boolean }>(
    `select ok from sync_log where tournament_id = $1 and kind = 'scores' order by at desc limit 3`,
    [t.id],
  )
  if (recent.length === 3 && recent.every((r) => !r.ok)) every = 2 * HOUR
  if (!force && since(ctx, await lastSync(ctx, t.id, 'scores', true)) < every) {
    await flagStale(pending)
    return
  }
  if (credits !== null && credits <= 1) {
    await recordSync(ctx, t.id, 'scores', false, 'Out of Odds API credits; enter results manually in Admin')
    await flagStale(pending)
    return
  }

  let entries: ApiScore[]
  try {
    entries = await ctx.api.scores(t.sport_key)
  } catch (err) {
    await recordSync(ctx, t.id, 'scores', false, String(err), true)
    await flagStale(pending)
    return
  }
  // The scores feed also lists upcoming fixtures: use it to fill any gaps.
  await upsertEvents(ctx, t, entries)
  const stages = await getStages(ctx.db, t.id)
  const fresh = await getFixtures(ctx.db, t.id)
  const stageOf = new Map(stages.map((s) => [s.seq, s]))

  let settled = 0
  for (const f of fresh.filter((x) => !x.completed && !x.manual && now - x.kickoff_at.getTime() >= SCORES_AFTER_KICKOFF)) {
    const entry = entries.find((e) => e.id === f.api_id) ?? entries.find((e) => findFixture([f], e))
    if (entry?.completed) {
      const hs = scoreFor(entry, f.home_team)
      const as = scoreFor(entry, f.away_team)
      if (hs === null || as === null) {
        await setReview(ctx, f.id, 'API marked the match finished but sent no score — enter it manually')
        continue
      }
      const result = resultFromScore(hs, as)
      // Single-leg knockouts: the winner is known now (unless level). Two-legged ties
      // are decided on aggregate in resolveKnockouts.
      const stage = stageOf.get(f.stage_seq)
      const singleLegKnockout = !!stage && stage.kind !== 'group' && (stage.legs ?? 1) === 1
      const winner = singleLegKnockout && result !== 'D' ? (result === 'H' ? f.home_team : f.away_team) : null
      await ctx.db.query(
        `update fixtures set completed = true, home_score = $2, away_score = $3, result = $4, winner = $5, needs_review = null
         where id = $1 and not manual`,
        [f.id, hs, as, result, winner],
      )
      settled++
    } else {
      await flagStale([f])
    }
  }
  await recordSync(ctx, t.id, 'scores', true, `${settled} results recorded`, true)
}

async function setReview(ctx: EngineCtx, fixtureId: number, reason: string) {
  await ctx.db.query(`update fixtures set needs_review = $2 where id = $1 and needs_review is distinct from $2`, [fixtureId, reason])
}

/**
 * Knockout ties: the scores feed doesn't include penalty shoot-outs, so a level
 * score is resolved by spotting which team turns up in a later round's fixture.
 * Two-legged ties are decided on aggregate once both legs are in.
 * Also records the champion once the final has a winner.
 */
export async function resolveKnockouts(ctx: EngineCtx, t: Tournament) {
  const stages = await getStages(ctx.db, t.id)
  const fixtures = await getFixtures(ctx.db, t.id)
  const kindOf = new Map(stages.map((s) => [s.seq, s.kind]))
  const laterAppearance = (seq: number, team: string, kinds: string[]) =>
    fixtures.some(
      (x) => x.stage_seq > seq && kinds.includes(kindOf.get(x.stage_seq)!) && (sameTeam(x.home_team, team) || sameTeam(x.away_team, team)),
    )
  const fromNextRound = (seq: number, a: string, b: string): string | null => {
    if (laterAppearance(seq, a, ['knockout']) || laterAppearance(seq, b, ['placement'])) return a
    if (laterAppearance(seq, b, ['knockout']) || laterAppearance(seq, a, ['placement'])) return b
    return null
  }

  for (const stage of stages.filter((s) => s.kind !== 'group')) {
    const own = fixtures.filter((f) => f.stage_seq === stage.seq)
    const legs = stage.legs ?? 1

    if (legs === 1) {
      for (const f of own) {
        if (!f.completed || f.winner) continue
        const winner = fromNextRound(stage.seq, f.home_team, f.away_team)
        if (winner) {
          await ctx.db.query(`update fixtures set winner = $2, needs_review = null where id = $1`, [f.id, winner])
          ctx.actions.push(`[t${t.id}] ${f.home_team} v ${f.away_team} level: ${winner} advanced (seen in next round)`)
        } else if (stage.kind !== 'placement') {
          await setReview(ctx, f.id, 'Level after extra time — who won on penalties?')
        }
      }
      continue
    }

    for (const tie of tiesOf(own)) {
      const last = decidingLeg(tie, legs)
      if (!last || last.winner) continue
      const outcome = aggregateOutcome(tie, legs)
      if (outcome.status === 'pending') continue
      const [a, b] = tie.teams
      const winner = outcome.status === 'won' ? outcome.winner : fromNextRound(stage.seq, a, b)
      if (winner) {
        await ctx.db.query(`update fixtures set winner = $2, needs_review = null where id = $1`, [last.id, winner])
        const [ga, gb] = aggregate(tie)
        ctx.actions.push(`[t${t.id}] ${a} v ${b}: ${winner} through (${ga}–${gb} on aggregate)`)
      } else {
        await setReview(ctx, last.id, 'Level on aggregate — who went through (extra time / penalties)?')
      }
    }
  }

  const finalStage = stages[stages.length - 1]
  const [final] = await ctx.db.query<Fixture>(
    `select * from fixtures where tournament_id = $1 and stage_seq = $2 and completed and winner is not null`,
    [t.id, finalStage.seq],
  )
  if (final && t.status === 'active') {
    await ctx.db.query(`update tournaments set champion = $2, status = 'complete' where id = $1`, [t.id, final.winner])
    ctx.actions.push(`[t${t.id}] Champion: ${final.winner}`)
  }
}

/**
 * Daily: look for known tournaments that have become active
 * on The Odds API and create a pool for them. Free (the /sports endpoint costs nothing).
 */
export async function discoverTournaments(ctx: EngineCtx, force = false) {
  if (!ctx.api) return
  if (!force && since(ctx, await lastSync(ctx, null, 'discover', true)) < DAY) return
  try {
    const sports = await ctx.api.sports()
    const existing = await ctx.db.query<Tournament>(`select * from tournaments`)
    const created: string[] = []
    for (const preset of COMPETITIONS) {
      const sport = sports.find((s) => s.key === preset.sportKey)
      const outright = sports.find((s) => s.has_outrights && s.key.startsWith(preset.sportKey) && s.key !== preset.sportKey)
      // Fill in an outright market that appeared after the tournament was created.
      for (const t of existing.filter((x) => x.sport_key === preset.sportKey && x.status === 'active' && !x.outright_key)) {
        if (outright?.active) await ctx.db.query(`update tournaments set outright_key = $2 where id = $1`, [t.id, outright.key])
      }
      if (!sport?.active || env('AUTO_CREATE_TOURNAMENTS') === 'false') continue
      let name: string
      let startsAfter: Date | null = null
      let events: ApiEvent[]
      if (preset.fromCalendar) {
        // Club competitions are listed all season: only create a pool for a calendar
        // entry starting within CLUB_CREATE_AHEAD, and ignore matches before its start.
        const entry = UPCOMING.find((u) => {
          const start = Date.parse(`${u.start}T00:00:00Z`)
          return u.sportKey === preset.sportKey && ctx.now.getTime() >= start - CLUB_CREATE_AHEAD && ctx.now.getTime() <= Date.parse(`${u.end}T23:59:59Z`)
        })
        if (!entry || existing.some((t) => t.sport_key === preset.sportKey && t.name === entry.name)) continue
        name = entry.name
        startsAfter = new Date(`${entry.start}T00:00:00Z`)
        events = await ctx.api.events(preset.sportKey)
      } else {
        const recent = existing.some(
          (t) => t.sport_key === preset.sportKey && (t.status === 'active' || ctx.now.getTime() - t.created_at.getTime() < 180 * DAY),
        )
        if (recent) continue
        events = await ctx.api.events(preset.sportKey)
        if (events.length === 0) continue
        const year = new Date(Math.min(...events.map((e) => new Date(e.commence_time).getTime()))).getUTCFullYear()
        name = `${preset.name} ${year}`
      }
      const t = await createTournament(ctx.db, {
        name,
        sport_key: preset.sportKey,
        outright_key: outright?.active ? outright.key : null,
        format: preset.format,
        starts_after: startsAfter,
      })
      await upsertEvents(ctx, t, events)
      created.push(t.name)
    }
    await recordSync(ctx, null, 'discover', true, created.length ? `created ${created.join(', ')}` : 'no new tournaments')
  } catch (err) {
    await recordSync(ctx, null, 'discover', false, String(err))
  }
}
