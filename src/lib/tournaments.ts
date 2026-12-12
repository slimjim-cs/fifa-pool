import type { Db } from './db'
import { FORMATS, defaultHasWindow } from './formats'
import type { Fixture, Stage, Tournament } from './types'

export interface NewTournament {
  name: string
  sport_key: string
  outright_key?: string | null
  format: string
  stake?: number
  tokens_per_window?: number
  missed_pick_policy?: 'favorite' | 'loss'
  starts_after?: Date | null
}

export async function createTournament(db: Db, t: NewTournament): Promise<Tournament> {
  const format = FORMATS[t.format]
  if (!format) throw new Error(`Unknown format "${t.format}"`)
  return db.tx(async (tx) => {
    const [row] = await tx.query<Tournament>(
      `insert into tournaments (name, sport_key, outright_key, format, stake, tokens_per_window, missed_pick_policy, starts_after)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
      [
        t.name,
        t.sport_key,
        t.outright_key ?? null,
        t.format,
        t.stake ?? 100,
        t.tokens_per_window ?? 32,
        t.missed_pick_policy ?? 'favorite',
        t.starts_after ?? null,
      ],
    )
    for (const [i, s] of format.stages.entries()) {
      await tx.query(
        `insert into stages (tournament_id, seq, name, kind, match_count, legs, byes, has_picks, has_window)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          row.id, i, s.name, s.kind, s.matchCount, s.legs ?? 1, s.byes ?? 0,
          s.kind === 'group' || (!!format.picksAllStages && s.kind !== 'placement'),
          defaultHasWindow(format.stages, i),
        ],
      )
    }
    return row
  })
}

export async function getTournament(db: Db, id: number) {
  const [t] = await db.query<Tournament>(`select * from tournaments where id = $1`, [id])
  return t ?? null
}

/** The tournament pages show by default: newest active, else newest completed. */
export async function currentTournament(db: Db, id?: number | null): Promise<Tournament | null> {
  if (id) return getTournament(db, id)
  const [t] = await db.query<Tournament>(
    `select * from tournaments where status <> 'archived'
     order by (status = 'active') desc, created_at desc limit 1`,
  )
  return t ?? null
}

export async function listTournaments(db: Db) {
  return db.query<Tournament>(`select * from tournaments order by created_at desc`)
}

export async function getStages(db: Db, tournamentId: number) {
  return db.query<Stage>(`select * from stages where tournament_id = $1 order by seq`, [tournamentId])
}

export async function getFixtures(db: Db, tournamentId: number) {
  return db.query<Fixture>(`select * from fixtures where tournament_id = $1 order by kickoff_at, id`, [tournamentId])
}
