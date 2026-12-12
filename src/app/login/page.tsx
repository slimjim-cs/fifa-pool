import { adminLogin, login, register } from '../actions'
import { ActionForm } from '@/components/client'
import { getDb } from '@/lib/db'
import type { SearchParams } from '@/lib/page-data'
import { env } from '@/lib/env'

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams
  const db = await getDb()
  const players = await db.query<{ id: number; name: string; has_pin: boolean }>(
    `select id, name, pin_hash is not null as has_pin from participants where active and bot_strategy is null order by name`,
  )
  const registration = env('REGISTRATION_OPEN') !== 'false'

  return (
    <div className="login stack">
      <h1>Sign in</h1>
      {players.length > 0 && (
        <div className="card">
          <ActionForm action={login} className="stack">
            <label className="field">
              Who are you?
              <select name="participant" required defaultValue="">
                <option value="" disabled>Choose your name</option>
                {players.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}{p.has_pin ? '' : ' (new: set a PIN)'}</option>
                ))}
              </select>
            </label>
            <label className="field">
              PIN
              <input name="pin" type="password" inputMode="numeric" autoComplete="current-password" placeholder="4–8 digits" required />
            </label>
            <button className="btn primary">Sign in</button>
            <p className="muted small">First time? The PIN you type now becomes yours. Forgot it? Ask the admin to reset it.</p>
          </ActionForm>
        </div>
      )}

      {registration && (
        <details className="card" open={players.length === 0}>
          <summary>New player</summary>
          <ActionForm action={register} className="stack">
            <label className="field">Name<input name="name" required maxLength={30} /></label>
            <label className="field">
              Choose a PIN
              <input name="pin" type="password" inputMode="numeric" autoComplete="new-password" placeholder="4–8 digits" required />
            </label>
            <button className="btn primary">Join the pool</button>
          </ActionForm>
        </details>
      )}

      <details className="card" open={sp.admin === '1'}>
        <summary>Admin</summary>
        <ActionForm action={adminLogin} className="stack">
          <label className="field">Admin password<input name="password" type="password" required /></label>
          <button className="btn">Sign in as admin</button>
        </ActionForm>
      </details>
    </div>
  )
}
