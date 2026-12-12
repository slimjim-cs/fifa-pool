import { loadTournament, type SearchParams } from '@/lib/page-data'

export default async function RulesPage({ searchParams }: { searchParams: SearchParams }) {
  const { t, stages } = await loadTournament(searchParams)
  const stake = t?.stake ?? 100
  const tokens = t?.tokens_per_window ?? 32
  const favourite = (t?.missed_pick_policy ?? 'favorite') === 'favorite'
  const everyStage = stages.some((s) => s.has_picks && s.kind !== 'group')
  const twoLegs = stages.some((s) => s.legs > 1)
  const byes = stages.reduce((n, s) => n + s.byes, 0)
  const windows = stages.filter((s) => s.has_window).map((s) => (s.kind === 'group' ? 'before the group stage' : `before the ${s.name}`))

  return (
    <div className="stack" style={{ maxWidth: 680 }}>
      <h1>Rules</h1>

      <div className="card stack">
        <h2>1. Match picks ({everyStage ? 'every match' : 'group stage'})</h2>
        <p>Every player has a fake <b>${stake}</b> on <b>every</b> {everyStage ? '' : 'group-stage '}match. Pick one of:</p>
        <ul style={{ paddingLeft: 20 }}>
          <li><b>Home win</b>, <b>Draw</b> or <b>Away win</b>, at the bookmakers&apos; odds</li>
          <li><b>1X</b> (home or draw) or <b>X2</b> (away or draw): safer, lower odds</li>
        </ul>
        <p>A winning pick pays ${stake} × (odds − 1); a losing pick costs ${stake}. Biggest total wins.</p>
        {twoLegs && (
          <p>
            In two-legged ties, <b>each leg is its own pick</b>, settled on that match&apos;s final score as reported
            (which includes extra time in a second leg). Who goes through is decided on aggregate.
          </p>
        )}
        <p>
          You can change your pick until kickoff. Odds update until then, and <b>everyone is paid at the odds
          at kickoff</b>, so picking early or late gives no edge. Other players&apos; picks are revealed at kickoff.
        </p>
        <p>
          <b>There&apos;s no skipping.</b> If you haven&apos;t picked by kickoff,{' '}
          {favourite ? 'you get the favourite automatically.' : `you lose the $${stake} stake.`} Auto-picks are marked
          with * everywhere, so it&apos;s always clear who picked what.
        </p>
      </div>

      <div className="card stack">
        <h2>2. Champion tokens ({everyStage ? 'each round' : 'knockouts'})</h2>
        <p>
          A window opens {windows.length ? windows.join(', ') : 'before each knockout round'}. Each time you get{' '}
          <b>{tokens} new tokens</b> to spread over the teams still in it, at that moment&apos;s odds to win the
          whole tournament. The odds are frozen when the window opens, so everyone gets the same price.
        </p>
        {byes > 0 && (
          <p>
            The {byes} teams that skip the first round (byes) are included from the first window, since they&apos;re still in it.
          </p>
        )}
        <p>
          When the champion is crowned, each token on them pays its locked-in odds (for example, 10 tokens at
          6.00 = 60 points). Tokens on every other team are worth nothing. Most points wins.
        </p>
        <p>
          Your tokens can be moved freely until the window closes at the round&apos;s first kickoff.{' '}
          {favourite ? 'Unplaced tokens go on the favourite' : 'Unplaced tokens are lost'} when it closes. Your
          earlier tokens stay where they are, so a bad round never knocks you out.
        </p>
        <p className="muted small">
          Odds come from bookmakers&apos; &ldquo;tournament winner&rdquo; market when one is available. Otherwise
          they&apos;re estimated by simulating the rest of the tournament from the match odds (marked &ldquo;est.&rdquo;).
        </p>
      </div>

      <div className="card stack">
        <h2>Standings</h2>
        <p>
          <b>Expected</b> points = what your tokens are worth on average if the latest odds are right.{' '}
          <b>Best case</b> = your points if the best team you still hold wins.
        </p>
        <p className="muted small">Bots (All Favourites, All Underdogs, All Draws) play a fixed strategy as benchmarks.</p>
      </div>
    </div>
  )
}
