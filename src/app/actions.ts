'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { UserError, saveAllocations, savePick, setExtraTeams } from '@/lib/actions-core'
import {
  checkAdminPassword,
  clearSession,
  getSession,
  hashPin,
  requireAdmin,
  requirePlayer,
  setSession,
  verifyPin,
} from '@/lib/auth'
import { getDb } from '@/lib/db'
import { runTick } from '@/lib/engine/tick'
import { getOddsApi } from '@/lib/odds-api'
import { resultFromScore } from '@/lib/odds-math'
import { aggregateOutcome, decidingLeg, tiesOf } from '@/lib/ties'
import { createTournament } from '@/lib/tournaments'
import type { Fixture, Participant } from '@/lib/types'
import { env } from '@/lib/env'

export type ActionState = { ok?: string; error?: string } | null

async function guard(fn: () => Promise<string | void>): Promise<ActionState> {
  try {
    const ok = await fn()
    revalidatePath('/', 'layout')
    return { ok: ok || 'Saved' }
  } catch (err) {
    if (err instanceof UserError) return { error: err.message }
    // redirect() works by throwing; let it through.
    if (err && typeof err === 'object' && 'digest' in err) throw err
    console.error(err)
    return { error: 'Something went wrong' }
  }
}

const PIN = /^\d{4,8}$/

// ── Players ──────────────────────────────────────────────────────────────

export async function login(_: ActionState, form: FormData): Promise<ActionState> {
  const id = Number(form.get('participant'))
  const pin = String(form.get('pin') ?? '')
  const db = await getDb()
  const [p] = await db.query<Participant & { failed_logins: number; locked_until: Date | null }>(
    `select * from participants where id = $1 and active and bot_strategy is null`,
    [id],
  )
  if (!p) return { error: 'Pick your name' }
  if (p.locked_until && p.locked_until > new Date()) return { error: 'Too many wrong PINs. Try again in 15 minutes.' }
  if (!PIN.test(pin)) return { error: 'PIN must be 4–8 digits' }
  if (!p.pin_hash) {
    await db.query(`update participants set pin_hash = $2 where id = $1 and pin_hash is null`, [p.id, hashPin(pin)])
  } else if (!verifyPin(pin, p.pin_hash)) {
    const fails = p.failed_logins + 1
    await db.query(`update participants set failed_logins = $2, locked_until = $3 where id = $1`, [
      p.id,
      fails >= 5 ? 0 : fails,
      fails >= 5 ? new Date(Date.now() + 15 * 60_000) : null,
    ])
    return { error: 'Wrong PIN' }
  }
  await db.query(`update participants set failed_logins = 0, locked_until = null where id = $1`, [p.id])
  const session = await getSession()
  await setSession({ pid: p.id, admin: session?.admin ?? false })
  redirect('/')
}

export async function register(_: ActionState, form: FormData): Promise<ActionState> {
  if (env('REGISTRATION_OPEN') === 'false') return { error: 'Ask the admin to add you' }
  const name = String(form.get('name') ?? '').trim()
  const pin = String(form.get('pin') ?? '')
  if (name.length < 2 || name.length > 30) return { error: 'Name must be 2–30 characters' }
  if (!PIN.test(pin)) return { error: 'PIN must be 4–8 digits' }
  const db = await getDb()
  const rows = await db.query<{ id: number }>(
    `insert into participants (name, pin_hash) values ($1, $2) on conflict (name) do nothing returning id`,
    [name, hashPin(pin)],
  )
  if (!rows.length) return { error: 'That name is taken' }
  const session = await getSession()
  await setSession({ pid: rows[0].id, admin: session?.admin ?? false })
  redirect('/')
}

export async function logout() {
  await clearSession()
  redirect('/login')
}

export async function pickAction(fixtureId: number, pick: string): Promise<ActionState> {
  const me = await requirePlayer()
  return guard(async () => savePick(await getDb(), me.id, fixtureId, pick))
}

export async function allocateAction(
  tournamentId: number,
  stageSeq: number,
  allocations: { team: string; tokens: number }[],
): Promise<ActionState> {
  const me = await requirePlayer()
  return guard(async () => saveAllocations(await getDb(), me.id, tournamentId, stageSeq, allocations))
}

// ── Admin ────────────────────────────────────────────────────────────────

export async function adminLogin(_: ActionState, form: FormData): Promise<ActionState> {
  if (!checkAdminPassword(String(form.get('password') ?? ''))) return { error: 'Wrong password' }
  const s = await getSession()
  await setSession({ pid: s?.pid ?? null, admin: true })
  redirect('/admin')
}

export async function syncNowAction(): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const actions = await runTick({ db: await getDb(), api: getOddsApi(), force: true })
    return actions.join(' · ')
  })
}

export async function createTournamentAction(_: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const name = String(form.get('name') ?? '').trim()
    const sport_key = String(form.get('sport_key') ?? '').trim()
    if (!name || !sport_key) throw new UserError('Name and competition are required')
    const db = await getDb()
    await createTournament(db, {
      name,
      sport_key,
      outright_key: String(form.get('outright_key') ?? '').trim() || null,
      format: String(form.get('format')),
      stake: Number(form.get('stake') || 100),
      tokens_per_window: Number(form.get('tokens') || 32),
      missed_pick_policy: form.get('policy') === 'loss' ? 'loss' : 'favorite',
    })
    await runTick({ db, api: getOddsApi(), force: true })
    return `Created ${name}`
  })
}

export async function updateTournamentAction(_: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const id = Number(form.get('id'))
    const status = String(form.get('status'))
    if (!['active', 'complete', 'archived'].includes(status)) throw new UserError('Bad status')
    await (await getDb()).query(
      `update tournaments set name = $2, outright_key = nullif($3, ''), missed_pick_policy = $4, status = $5 where id = $1`,
      [id, String(form.get('name')), String(form.get('outright_key') ?? ''), form.get('policy') === 'loss' ? 'loss' : 'favorite', status],
    )
  })
}

export async function updateStageAction(_: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const db = await getDb()
    const t = Number(form.get('tournament_id'))
    const seq = Number(form.get('seq'))
    await db.query(`update stages set match_count = $4,
         has_window = case when window_status = 'pending' then $3 else has_window end
       where tournament_id = $1 and seq = $2`, [
      t,
      seq,
      form.get('has_window') === 'on',
      Number(form.get('match_count')),
    ])
  })
}

export async function setResultAction(_: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const db = await getDb()
    const id = Number(form.get('fixture_id'))
    const [f] = await db.query<Fixture>(`select * from fixtures where id = $1`, [id])
    if (!f) throw new UserError('Fixture not found')
    const hs = Number(form.get('home_score'))
    const as = Number(form.get('away_score'))
    if (!Number.isInteger(hs) || !Number.isInteger(as) || hs < 0 || as < 0) throw new UserError('Enter both scores')
    const result = resultFromScore(hs, as)
    const winnerField = String(form.get('winner') ?? '')
    const [stage] = await db.query<{ kind: string; legs: number }>(
      `select kind, legs from stages where tournament_id = $1 and seq = $2`,
      [f.tournament_id, f.stage_seq],
    )
    let winner: string | null = null
    if (stage && stage.kind !== 'group' && stage.legs === 1) {
      winner = result === 'H' ? f.home_team : result === 'A' ? f.away_team : winnerField || null
      if (!winner) throw new UserError('Level score: choose who won on penalties')
    } else if (stage && stage.legs > 1) {
      // Two-legged tie: only the deciding leg carries the winner, on aggregate.
      const stageFixtures = await db.query<Fixture>(`select * from fixtures where tournament_id = $1 and stage_seq = $2`, [f.tournament_id, f.stage_seq])
      const tie = tiesOf(stageFixtures).find((x) => x.legs.some((l) => l.id === id))
      if (tie && decidingLeg(tie, stage.legs)?.id === id) {
        const legs = tie.legs.map((l) => (l.id === id ? { ...l, completed: true, home_score: hs, away_score: as } : l))
        const outcome = aggregateOutcome({ ...tie, legs }, stage.legs)
        if (outcome.status === 'won') winner = outcome.winner
        else if (outcome.status === 'level') {
          winner = winnerField || null
          if (!winner) throw new UserError('Level on aggregate: choose who went through')
        }
      }
    }
    await db.query(
      `update fixtures set completed = true, manual = true, home_score = $2, away_score = $3, result = $4, winner = $5, needs_review = null
       where id = $1`,
      [id, hs, as, result, winner],
    )
    await runTick({ db, api: getOddsApi() })
    return `${f.home_team} ${hs}–${as} ${f.away_team} saved`
  })
}

export async function setOddsAction(_: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const odds = ['home', 'draw', 'away'].map((k) => Number(form.get(k)))
    if (odds.some((o) => !(o > 1))) throw new UserError('Odds must be decimal numbers above 1')
    await (await getDb()).query(
      `update fixtures set odds_home = $2, odds_draw = $3, odds_away = $4, odds_books = 0, odds_updated_at = now(),
         needs_review = case when needs_review like 'No odds%' then null else needs_review end
       where id = $1`,
      [Number(form.get('fixture_id')), ...odds],
    )
  })
}

export async function dismissReviewAction(fixtureId: number): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    await (await getDb()).query(`update fixtures set needs_review = null where id = $1`, [fixtureId])
  })
}

export async function addParticipantAction(_: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const name = String(form.get('name') ?? '').trim()
    const bot = String(form.get('bot') ?? '') || null
    if (name.length < 2) throw new UserError('Enter a name')
    const rows = await (await getDb()).query(
      `insert into participants (name, bot_strategy) values ($1, $2) on conflict (name) do nothing returning id`,
      [name, bot],
    )
    if (!rows.length) throw new UserError('That name is taken')
    return `Added ${name}`
  })
}

export async function participantAction(id: number, op: 'reset_pin' | 'toggle_active'): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const db = await getDb()
    if (op === 'reset_pin') {
      await db.query(`update participants set pin_hash = null, failed_logins = 0, locked_until = null where id = $1`, [id])
      return 'PIN cleared: they set a new one next time they sign in'
    }
    await db.query(`update participants set active = not active where id = $1`, [id])
  })
}

export async function setExtraTeamsAction(_: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin()
  return guard(async () => {
    const db = await getDb()
    const teams = [
      ...form.getAll('team').map(String),
      ...String(form.get('more') ?? '').split(/\r?\n|,/),
    ]
    await setExtraTeams(db, Number(form.get('tournament_id')), teams)
    await runTick({ db, api: getOddsApi() })
    return 'Teams with byes saved'
  })
}
