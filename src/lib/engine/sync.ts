import { COMPETITIONS } from '../formats'
import type { ApiEvent, ApiScore } from '../odds-api'
import { consensusH2h, resultFromScore } from '../odds-math'
import { isPlaceholderTeam, sameTeam } from '../teams'
import { createTournament, getFixtures, getStages } from '../tournaments'
import type { Fixture, Tournament } from '../types'
import { type EngineCtx, HOUR, MINUTE, creditsRemaining, lastSync, recordSync, since } from './context'
import { assignStages } from './stages'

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
  for (const e of events) {
    if (isPlaceholderTeam(e.home_team) || isPlaceholderTeam(e.away_team)) continue
    const kickoff = new Date(e.commence_time)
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
  const kindOf = new Map(stages.map((s) => [s.seq, s.kind]))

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
      const knockout = kindOf.get(f.stage_seq) !== 'group'
      const winner = knockout && result !== 'D' ? (result === 'H' ? f.home_team : f.away_team) : null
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
 * Also records the champion once the final has a winner.
 */
export async function resolveKnockouts(ctx: EngineCtx, t: Tournament) {
  const stages = await getStages(ctx.db, t.id)
  const fixtures = await getFixtures(ctx.db, t.id)
  const kindOf = new Map(stages.map((s) => [s.seq, s.kind]))
  for (const f of fixtures) {
    if (!f.completed || f.winner || kindOf.get(f.stage_seq) === 'group') continue
    const later = fixtures.filter((x) => x.stage_seq > f.stage_seq)
    const appearsIn = (team: string, kinds: string[]) =>
      later.some((x) => kinds.includes(kindOf.get(x.stage_seq)!) && (sameTeam(x.home_team, team) || sameTeam(x.away_team, team)))
    let winner: string | null = null
    if (appearsIn(f.home_team, ['knockout']) || appearsIn(f.away_team, ['placement'])) winner = f.home_team
    else if (appearsIn(f.away_team, ['knockout']) || appearsIn(f.home_team, ['placement'])) winner = f.away_team
    if (winner) {
      await ctx.db.query(`update fixtures set winner = $2, needs_review = null where id = $1`, [f.id, winner])
      ctx.actions.push(`[t${t.id}] ${f.home_team} v ${f.away_team} level: ${winner} advanced (seen in next round)`)
    } else if (kindOf.get(f.stage_seq) !== 'placement') {
      await setReview(ctx, f.id, 'Level after extra time — who won on penalties?')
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
 * Daily: look for known men's international tournaments that have become active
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
      if (!sport?.active) continue
      const recent = existing.some(
        (t) => t.sport_key === preset.sportKey && (t.status === 'active' || ctx.now.getTime() - t.created_at.getTime() < 180 * DAY),
      )
      if (recent || process.env.AUTO_CREATE_TOURNAMENTS === 'false') continue
      const events = await ctx.api.events(preset.sportKey)
      if (events.length === 0) continue
      const year = new Date(Math.min(...events.map((e) => new Date(e.commence_time).getTime()))).getUTCFullYear()
      const t = await createTournament(ctx.db, {
        name: `${preset.name} ${year}`,
        sport_key: preset.sportKey,
        outright_key: outright?.active ? outright.key : null,
        format: preset.format,
      })
      await upsertEvents(ctx, t, events)
      created.push(t.name)
    }
    await recordSync(ctx, null, 'discover', true, created.length ? `created ${created.join(', ')}` : 'no new tournaments')
  } catch (err) {
    await recordSync(ctx, null, 'discover', false, String(err))
  }
}
