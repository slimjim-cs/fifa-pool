import { NextResponse } from 'next/server'
import { getDb } from '@/lib/db'
import { runTick } from '@/lib/engine/tick'
import { getOddsApi } from '@/lib/odds-api'
import { env } from '@/lib/env'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * GET /api/cron: run one sync pass. Called by Vercel Cron (daily on the free
 * plan) and optionally by the GitHub Actions workflow (hourly). Vercel sends
 * `Authorization: Bearer $CRON_SECRET` automatically when CRON_SECRET is set.
 */
export async function GET(request: Request) {
  const secret = env('CRON_SECRET')
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const actions = await runTick({ db: await getDb(), api: getOddsApi() })
  return NextResponse.json({ ok: true, at: new Date().toISOString(), actions })
}
