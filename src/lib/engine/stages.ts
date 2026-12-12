import type { Fixture, Stage } from '../types'

/**
 * Assign each fixture to a stage by kickoff order: the first `match_count`
 * fixtures are the group stage, the next N are the first knockout round, etc.
 * Fixtures an admin has pinned (stage_locked) keep their stage and use up a slot.
 * Returns a map of fixture id -> stage seq for every unpinned fixture.
 */
export function assignStages(
  fixtures: Pick<Fixture, 'id' | 'kickoff_at' | 'stage_seq' | 'stage_locked'>[],
  stages: Pick<Stage, 'seq' | 'match_count'>[],
): Map<number, number> {
  const ordered = [...stages].sort((a, b) => a.seq - b.seq)
  const used = new Map<number, number>(ordered.map((s) => [s.seq, 0]))
  for (const f of fixtures) if (f.stage_locked) used.set(f.stage_seq, (used.get(f.stage_seq) ?? 0) + 1)

  const result = new Map<number, number>()
  const sorted = fixtures
    .filter((f) => !f.stage_locked)
    .sort((a, b) => a.kickoff_at.getTime() - b.kickoff_at.getTime() || a.id - b.id)
  let p = 0
  for (const f of sorted) {
    while (p < ordered.length - 1 && used.get(ordered[p].seq)! >= ordered[p].match_count) p++
    const seq = ordered[p].seq
    used.set(seq, used.get(seq)! + 1)
    result.set(f.id, seq)
  }
  return result
}

/** The stage before `seq` that decides who reaches it (skips the third-place match). */
export function feederStage(stages: Stage[], seq: number): Stage | null {
  const before = stages.filter((s) => s.seq < seq && s.kind !== 'placement').sort((a, b) => b.seq - a.seq)
  return before[0] ?? null
}
