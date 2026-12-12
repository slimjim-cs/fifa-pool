import { describe, expect, it } from 'vitest'
import { championProbabilities, inferGroups } from '../src/lib/champion-model'
import { daysUntil, formatDateRange, UPCOMING, upcomingTournaments } from '../src/lib/calendar'
import { assignStages } from '../src/lib/engine/stages'
import { COMPETITIONS, FORMATS } from '../src/lib/formats'
import { consensusH2h, consensusOutright, doubleChance, favourite, pickWins } from '../src/lib/odds-math'
import { pickProfit } from '../src/lib/standings'
import { flag, isPlaceholderTeam, sameTeam } from '../src/lib/teams'
import type { Fixture, Pick } from '../src/lib/types'

const book = (key: string, h: number, d: number, a: number) => ({
  key,
  title: key,
  markets: [{ key: 'h2h', outcomes: [{ name: 'USA', price: h }, { name: 'Draw', price: d }, { name: 'Mexico', price: a }] }],
})

describe('odds', () => {
  it('takes the median across bookmakers and matches team spellings', () => {
    const o = consensusH2h([book('a', 2.0, 3.2, 3.8), book('b', 2.2, 3.4, 3.5), book('c', 2.1, 3.3, 3.6)], 'United States', 'Mexico', undefined)
    expect(o).toEqual({ home: 2.1, draw: 3.3, away: 3.6, books: 3 })
  })
  it('prefers a configured bookmaker', () => {
    const o = consensusH2h([book('a', 2.0, 3.2, 3.8), book('draftkings', 2.5, 3.0, 3.0)], 'USA', 'Mexico', 'draftkings')
    expect(o?.home).toBe(2.5)
  })
  it('handles outright markets', () => {
    const m = consensusOutright([
      { key: 'a', title: 'a', markets: [{ key: 'outrights', outcomes: [{ name: 'Spain', price: 5 }, { name: 'France', price: 6 }] }] },
      { key: 'b', title: 'b', markets: [{ key: 'outrights', outcomes: [{ name: 'Spain', price: 6 }] }] },
    ])
    expect(m.get('Spain')).toBe(5.5)
    expect(m.get('France')).toBe(6)
  })
  it('prices double chance and settles picks', () => {
    expect(doubleChance(2, 4)).toBe(1.33)
    expect(pickWins('HD', 'D')).toBe(true)
    expect(pickWins('AD', 'H')).toBe(false)
    expect(favourite({ home: 4, draw: 3.4, away: 1.9 })).toBe('A')
  })
})

describe('scoring', () => {
  const f = { completed: true, result: 'D', odds_home: 2, odds_draw: 3.5, odds_away: 4 } as Fixture
  const pick = (p: Pick['pick'], source: Pick['source'] = 'manual') => ({ fixture_id: 1, participant_id: 1, pick: p, source }) as Pick
  it('pays stake x (odds - 1) and loses the stake otherwise', () => {
    expect(pickProfit(f, pick('D'), 100)).toBe(250)
    expect(pickProfit(f, pick('H'), 100)).toBe(-100)
    expect(pickProfit(f, pick('HD'), 100)).toBeCloseTo(27, 0)
  })
  it('treats a missed pick as a lost stake and an unpriced match as void', () => {
    expect(pickProfit(f, pick(null, 'missed'), 100)).toBe(-100)
    expect(pickProfit({ ...f, odds_home: null }, pick('D'), 100)).toBe(0)
    expect(pickProfit({ ...f, completed: false }, pick('D'), 100)).toBeNull()
  })
})

describe('stages', () => {
  it('assigns fixtures to stages in kickoff order, respecting pinned fixtures', () => {
    const fx = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, kickoff_at: new Date(2028, 0, i + 1), stage_seq: 0, stage_locked: false }))
    fx[6] = { ...fx[6], stage_seq: 1, stage_locked: true } // admin pinned the last one to stage 1
    const stages = [{ seq: 0, match_count: 4 }, { seq: 1, match_count: 2 }, { seq: 2, match_count: 1 }]
    const a = assignStages(fx, stages)
    expect([1, 2, 3, 4, 5, 6].map((id) => a.get(id))).toEqual([0, 0, 0, 0, 1, 2])
    expect(a.has(7)).toBe(false)
  })
})

describe('teams', () => {
  it('normalises names and spots placeholders', () => {
    expect(sameTeam('Türkiye', 'Turkey')).toBe(true)
    expect(sameTeam("Côte d'Ivoire", 'Ivory Coast')).toBe(true)
    expect(sameTeam('Korea Republic', 'South Korea')).toBe(true)
    expect(isPlaceholderTeam('Winner Group A')).toBe(true)
    expect(isPlaceholderTeam('Winner Match 49')).toBe(true)
    expect(isPlaceholderTeam('Spain')).toBe(false)
    expect(flag('France')).toBe('🇫🇷')
  })
})

describe('champion model', () => {
  const odds = (h: number, d: number, a: number) => ({ home: h, draw: d, away: a })
  it('ranks stronger teams higher and sums to 1', () => {
    const p = championProbabilities({
      kind: 'knockout',
      ratingMatches: [
        { home: 'A', away: 'B', odds: odds(1.5, 4, 7) },
        { home: 'C', away: 'D', odds: odds(2.2, 3.2, 3.5) },
        { home: 'A', away: 'C', odds: odds(1.8, 3.5, 4.5) },
      ],
      teams: ['A', 'B', 'C', 'D'],
      sims: 5000,
    })
    const total = [...p.values()].reduce((s, x) => s + x, 0)
    expect(total).toBeCloseTo(1, 5)
    expect(p.get('A')!).toBeGreaterThan(p.get('C')!)
    expect(p.get('C')!).toBeGreaterThan(p.get('D')!)
    expect(p.get('D')!).toBeGreaterThan(p.get('B')!)
  })
  it('infers groups from group-stage fixtures', () => {
    const g = inferGroups([{ home: 'A', away: 'B' }, { home: 'C', away: 'D' }, { home: 'B', away: 'E' }])
    expect(g.map((x) => x.join(''))).toEqual(['ABE', 'CD'])
  })
})

describe('Gold Cup 2027 format (2 groups of 8, 4 games each)', () => {
  // Bands {0,1},{2,3},{4,5},{6,7}: each team plays its band partner and one team from each other band.
  const group = (p: string) => {
    const m: { home: string; away: string }[] = []
    for (let i = 0; i < 8; i++)
      for (let j = i + 1; j < 8; j++) if (j === (i ^ 1) || i % 2 === j % 2) m.push({ home: `${p}${i}`, away: `${p}${j}` })
    return m
  }
  const matches = [...group('A'), ...group('B')]

  it('has 32 group matches and two groups', () => {
    expect(FORMATS.teams16_two_groups.stages.map((s) => s.matchCount)).toEqual([32, 4, 2, 1])
    expect(matches).toHaveLength(32)
    expect(inferGroups(matches).map((g) => g.length)).toEqual([8, 8])
  })
  it('sends the top four of each group through in the model', () => {
    const p = championProbabilities({ kind: 'groups', ratingMatches: [], groupMatches: matches.map((m) => ({ ...m, odds: null, result: null })), qualifiers: 8, sims: 2000, seed: 1 })
    expect(p.size).toBe(16)
    expect([...p.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6)
  })
})

describe('tournament calendar', () => {
  it('formats date ranges', () => {
    expect(formatDateRange('2027-06-17', '2027-07-11')).toBe('17 Jun – 11 Jul 2027')
    expect(formatDateRange('2027-12-23', '2028-01-21')).toBe('23 Dec 2027 – 21 Jan 2028')
  })
  it('lists only unfinished tournaments, soonest first, all with known competitions', () => {
    const list = upcomingTournaments(new Date('2027-07-12T00:00:00Z'))
    expect(list.some((u) => u.name.includes('Gold Cup 2027'))).toBe(false)
    expect(list.map((u) => u.start)).toEqual([...list.map((u) => u.start)].sort())
    for (const u of UPCOMING) expect(COMPETITIONS.some((c) => c.sportKey === u.sportKey)).toBe(true)
    expect(daysUntil('2027-06-17', new Date('2027-06-10T23:00:00Z'))).toBe(7)
  })
})

describe('env', () => {
  it('forgives quotes, spaces and a pasted NAME= prefix', async () => {
    const { env } = await import('../src/lib/env')
    const url = 'postgresql://u:p@host.example.com:6543/postgres'
    for (const raw of [url, `'${url}'`, `"${url}"`, ` ${url} `, `DATABASE_URL=${url}`, `DATABASE_URL='${url}'`]) {
      process.env.TEST_DB = raw.replace('DATABASE_URL', 'TEST_DB')
      expect(env('TEST_DB')).toBe(url)
    }
    process.env.TEST_DB = '  '
    expect(env('TEST_DB')).toBeUndefined()
    delete process.env.TEST_DB
  })
})
