# Football Pool

A private betting pool for men's international football tournaments (World Cup, Euros,
Copa América, AFCON, Gold Cup, Asian Cup), plus the Champions League knockouts. It finds
the tournament, fixtures, odds and results by itself through [The Odds API](https://the-odds-api.com).

**Two games per tournament** (full rules in the app under *Rules*):

1. **Match picks:** a fake $100 on every group match (home / draw / away / 1X / X2).
   No skipping: a missed pick becomes the favourite, or a lost stake (a per-tournament setting).
   Everyone is paid at the kickoff odds, and picks are revealed at kickoff.
2. **Champion tokens:** before each knockout round (plus once before the group stage)
   everyone gets 32 new tokens to put on the eventual winner at that moment's odds.
   Tokens on the champion pay `tokens × locked odds`.

Benchmark bots (All Favourites / All Underdogs / All Draws) play automatically.

**Champions League** (format `ucl_knockout`): the pool covers the knockout phase only. Match picks
run on every leg of every round; ties are decided on aggregate; champion tokens before the
play-offs, R16, QF and SF. Because the API lists the competition all season, the pool is only
created from its entry in `src/lib/calendar.ts` (45 days before its start date), and matches
before that date are ignored. **Each season:** add the new knockout dates to the calendar, and
once the league phase ends, tick the 8 teams with byes under *Admin → Tournaments* so they're in
the first token window (otherwise that window is skipped).

## Setup (once)

1. **Database:** create a free Supabase project (or reuse the 2026 one: table names don't clash).
   Copy the *Transaction pooler* connection string from Project Settings → Database.
2. **Env vars:** copy `.env.local.example` to `.env.local` and fill it in. Add the same
   values in Vercel → Settings → Environment Variables.
3. **Tables:** `npm install && npm run db:setup`
4. **Deploy:** push to GitHub; Vercel builds it. `vercel.json` runs `/api/cron` daily.
   Page views also trigger a sync (at most every 5 minutes). For hourly syncs when nobody's
   visiting, set the two secrets described in `.github/workflows/sync.yml`.
5. Sign in on `/login` (Admin section) with `ADMIN_PASSWORD`. Add bots under Admin → Players.
   Friends sign themselves up with a name and PIN.

That's it. When one of the supported tournaments goes live on The Odds API (usually a few
weeks before kickoff, once bookmakers list matches), the daily sync creates the pool. You can
also create one by hand in Admin.

## How it runs itself

Everything happens in `runTick()` (`src/lib/engine/tick.ts`). It's idempotent, and each step has its own cooldown:

| Step | Odds API cost | When |
| --- | --- | --- |
| Discover tournaments (`/sports`) | free | daily |
| Fixtures (`/events`) | free | every 30 min |
| Match odds (`/odds`, h2h) | 1 per region | every 12 h, plus within 3 h of a kickoff |
| Kickoff: freeze odds, bot and auto picks | none | at kickoff |
| Results (`/scores`) | 2 | every 20 min while a match is over and unsettled |
| Champion windows | 1 (outright odds, if available) | open when the round's teams are known, close at its first kickoff |

A whole tournament uses about 200–300 credits, inside the free plan's 500/month. When
credits run low the pool cuts back to essential calls. Anything it can't settle by itself
(a final decided on penalties, a missing result) shows up under **Admin → Needs attention**.

Champion odds come from the bookmakers' outright market when the API has one (it usually only
does for the World Cup). Otherwise `src/lib/champion-model.ts` estimates them by fitting team
ratings to the match odds and simulating the rest of the tournament.

## Development

```bash
npm run demo     # fills a local embedded DB with a simulated tournament (no Supabase or API key needed)
npm run dev      # http://localhost:3000. Sign in as Alice / 1234, admin password "admin"
npm test         # unit tests + full-tournament simulations
npm run typecheck
```

Without `DATABASE_URL` the app uses PGlite (embedded Postgres) in `.data/`; delete that folder to reset.
