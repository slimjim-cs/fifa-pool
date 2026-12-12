# Football Pool — agent notes

Next.js 16 App Router + Postgres (Supabase in prod, PGlite locally/tests). See README.md for the game and setup.

## Commands
- `npm test`: vitest. `tests/tournament-sim.test.ts` and `tests/ucl-sim.test.ts` play whole tournaments against fake Odds APIs (`tests/fake-world.ts`, `tests/fake-ucl.ts`) with a simulated clock; run them after any engine change.
- `npm run typecheck`, `npm run build`
- `npm run demo` then `npm run dev`: local preview with simulated data (delete `.data/` to reset)
- `npm run db:setup`: apply `db/schema.sql` (idempotent) to `DATABASE_URL`

## Layout
- `db/schema.sql`: the whole schema. Table names intentionally differ from the 2026 app's.
- `src/lib/db.ts`: `Db` = `query(sql, params)` + `tx(fn)`; pg or PGlite. Use `$1` params, never string-build SQL.
- `src/lib/engine/`: everything automatic. `tick.ts` orchestrates; `sync.ts` (Odds API), `kickoff.ts` (auto/bot picks), `windows.ts` (champion window state machine), `stages.ts` (fixtures → stages by kickoff order and match counts).
- `src/lib/standings.ts`: P/L and token points are computed from picks + fixtures; nothing derived is stored.
- `src/lib/actions-core.ts`: player mutations with deadline checks (testable); `src/app/actions.ts` wraps them as server actions with auth.
- `src/lib/formats.ts`: tournament formats and the auto-discovered competitions list.
- `src/lib/calendar.ts`: hand-maintained dates of upcoming tournaments (home page). Club competitions (`fromCalendar`) are only auto-created from an entry here.
- `src/lib/ties.ts`: two-legged ties (stage `legs = 2`). The tie winner is stored on the deciding leg only. Stage `byes` = teams joining at that stage; the admin enters them (`tournaments.extra_teams`).
- `stages.has_picks` says which stages run match picks; never test `kind === 'group'` for that.

## Rules of thumb
- Engine functions take `ctx.now`; never call `new Date()` inside the engine (tests drive the clock).
- Every engine step must be idempotent and safe to run concurrently (guarded `update ... where status = ... returning`).
- Mind Odds API credits: `/events` and `/sports` are free; `/odds` costs 1 per region; `/scores` costs 2.
- Others' picks are hidden until kickoff; others' tokens until the window closes. Keep it that way.
- The old 2026 app is on the `main` branch.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
