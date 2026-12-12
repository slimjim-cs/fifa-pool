-- Pool schema. Idempotent: safe to run repeatedly (npm run db:setup).
-- Table names deliberately avoid the 2026 app's tables (users, matches, bets,
-- rounds, ...) so both can live in the same Supabase project.

create table if not exists participants (
  id            serial primary key,
  name          text not null unique,
  pin_hash      text,
  bot_strategy  text check (bot_strategy in ('favorites', 'underdogs', 'draws')),
  active        boolean not null default true,
  failed_logins int not null default 0,
  locked_until  timestamptz,
  created_at    timestamptz not null default now()
);

create table if not exists tournaments (
  id                 serial primary key,
  name               text not null,
  sport_key          text not null,          -- Odds API key for matches, e.g. soccer_uefa_european_championship
  outright_key       text,                   -- Odds API key for the winner market, if one exists
  format             text not null,          -- key into FORMATS (src/lib/formats.ts)
  stake              numeric not null default 100,
  tokens_per_window  int not null default 32,
  missed_pick_policy text not null default 'favorite' check (missed_pick_policy in ('favorite', 'loss')),
  status             text not null default 'active' check (status in ('active', 'complete', 'archived')),
  champion           text,
  created_at         timestamptz not null default now()
);

-- One row per stage of the tournament. Fixtures are assigned to stages in
-- kickoff order using match_count (group stage first, then each knockout round).
-- has_window = a champion-token window opens before this stage starts.
create table if not exists stages (
  tournament_id    int not null references tournaments(id) on delete cascade,
  seq              int not null,
  name             text not null,
  kind             text not null check (kind in ('group', 'knockout', 'placement')),
  match_count      int not null,
  has_window       boolean not null default false,
  window_status    text not null default 'pending' check (window_status in ('pending', 'open', 'closed', 'skipped')),
  window_opened_at timestamptz,
  window_closes_at timestamptz,
  window_note      text,
  primary key (tournament_id, seq)
);

create table if not exists fixtures (
  id              serial primary key,
  tournament_id   int not null references tournaments(id) on delete cascade,
  api_id          text,
  stage_seq       int not null default 0,
  stage_locked    boolean not null default false,  -- admin pinned the stage; don't reclassify
  home_team       text not null,
  away_team       text not null,
  kickoff_at      timestamptz not null,
  odds_home       numeric,
  odds_draw       numeric,
  odds_away       numeric,
  odds_books      int,
  odds_updated_at timestamptz,
  locked          boolean not null default false,  -- kickoff processed: picks frozen, auto-picks made
  completed       boolean not null default false,
  home_score      int,
  away_score      int,
  result          text check (result in ('H', 'D', 'A')),
  winner          text,                            -- team that advanced (knockout)
  manual          boolean not null default false,  -- admin entered the result; API won't overwrite
  needs_review    text,                            -- why the admin should look at this fixture
  unique (tournament_id, api_id)
);
create index if not exists fixtures_tournament_kickoff on fixtures (tournament_id, kickoff_at);

-- pick is null only for source = 'missed' (missed_pick_policy = 'loss').
create table if not exists picks (
  fixture_id     int not null references fixtures(id) on delete cascade,
  participant_id int not null references participants(id) on delete cascade,
  pick           text check (pick in ('H', 'D', 'A', 'HD', 'AD')),
  source         text not null default 'manual' check (source in ('manual', 'auto', 'bot', 'missed')),
  updated_at     timestamptz not null default now(),
  primary key (fixture_id, participant_id),
  check ((pick is null) = (source = 'missed'))
);

-- Champion odds frozen when a window opens. Only teams listed here can receive tokens.
create table if not exists window_odds (
  tournament_id int not null,
  stage_seq     int not null,
  team          text not null,
  decimal_odds  numeric not null check (decimal_odds > 1),
  source        text not null check (source in ('outright', 'model', 'manual')),
  primary key (tournament_id, stage_seq, team),
  foreign key (tournament_id, stage_seq) references stages(tournament_id, seq) on delete cascade
);

create table if not exists allocations (
  tournament_id  int not null,
  stage_seq      int not null,
  participant_id int not null references participants(id) on delete cascade,
  team           text not null,
  tokens         int not null check (tokens > 0),
  source         text not null default 'manual' check (source in ('manual', 'auto', 'bot')),
  updated_at     timestamptz not null default now(),
  primary key (tournament_id, stage_seq, participant_id, team, source),
  foreign key (tournament_id, stage_seq, team) references window_odds(tournament_id, stage_seq, team) on delete cascade
);

create table if not exists sync_log (
  id                bigserial primary key,
  tournament_id     int references tournaments(id) on delete cascade,
  kind              text not null,
  at                timestamptz not null,
  ok                boolean not null,
  credits_used      int,
  credits_remaining int,
  message           text
);
create index if not exists sync_log_kind_at on sync_log (kind, at desc);

create table if not exists app_state (
  id               int primary key default 1 check (id = 1),
  tick_lease_until timestamptz,
  last_tick_at     timestamptz
);
insert into app_state (id) values (1) on conflict (id) do nothing;

-- ── Additions (club competitions, two-legged ties). Idempotent. ──────────
-- starts_after: ignore API events before this (e.g. the Champions League league
--   phase when the pool covers only the knockouts).
-- extra_teams: teams that join in a later round (byes), entered by the admin.
-- known_teams: every team name the API has listed for this competition, for pickers.
alter table tournaments add column if not exists starts_after timestamptz;
alter table tournaments add column if not exists extra_teams text[] not null default '{}';
alter table tournaments add column if not exists known_teams text[] not null default '{}';
-- legs: 2 = two-legged ties (decided on aggregate). byes: teams joining at this stage.
-- has_picks: the $-per-match game runs on this stage (group stages; every stage for clubs).
alter table stages add column if not exists legs int not null default 1;
alter table stages add column if not exists byes int not null default 0;
alter table stages add column if not exists has_picks boolean;
update stages set has_picks = (kind = 'group') where has_picks is null;
alter table stages alter column has_picks set default false;
alter table stages alter column has_picks set not null;
