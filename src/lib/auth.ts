import 'server-only'
import crypto from 'node:crypto'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { getDb } from './db'
import type { Participant } from './types'
import { env } from './env'

/**
 * Lightweight auth for a friends' pool: each player has a name + 4–8 digit PIN
 * (set the first time they sign in), and the admin has a shared password.
 * Sessions are HMAC-signed cookies; no auth provider needed.
 */

const COOKIE = 'pool_session'
const MAX_AGE = 60 * 60 * 24 * 90 // 90 days

interface Session {
  pid: number | null
  admin: boolean
  exp: number
}

function secret(): string {
  const s = env('SESSION_SECRET')
  if (s) return s
  if (process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET must be set in production')
  return 'dev-only-secret'
}

function sign(data: string) {
  return crypto.createHmac('sha256', secret()).update(data).digest('base64url')
}

export function encodeSession(s: Session) {
  const data = Buffer.from(JSON.stringify(s)).toString('base64url')
  return `${data}.${sign(data)}`
}

export function decodeSession(value: string | undefined): Session | null {
  if (!value) return null
  const [data, mac] = value.split('.')
  if (!data || !mac) return null
  const expected = sign(data)
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null
  try {
    const s = JSON.parse(Buffer.from(data, 'base64url').toString()) as Session
    return s.exp > Date.now() ? s : null
  } catch {
    return null
  }
}

export async function getSession(): Promise<Session | null> {
  return decodeSession((await cookies()).get(COOKIE)?.value)
}

export async function setSession(s: Omit<Session, 'exp'>) {
  ;(await cookies()).set(COOKIE, encodeSession({ ...s, exp: Date.now() + MAX_AGE * 1000 }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: MAX_AGE,
    path: '/',
  })
}

export async function clearSession() {
  ;(await cookies()).delete(COOKIE)
}

export async function currentPlayer(): Promise<Participant | null> {
  const s = await getSession()
  if (!s?.pid) return null
  const db = await getDb()
  const [p] = await db.query<Participant>(`select * from participants where id = $1 and active and bot_strategy is null`, [s.pid])
  return p ?? null
}

export async function requirePlayer(): Promise<Participant> {
  const p = await currentPlayer()
  if (!p) redirect('/login')
  return p
}

export async function isAdmin(): Promise<boolean> {
  return !!(await getSession())?.admin
}

export async function requireAdmin() {
  if (!(await isAdmin())) redirect('/login?admin=1')
}

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  return `${salt}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`
}

export function verifyPin(pin: string, stored: string): boolean {
  const [salt, hash] = stored.split(':')
  const candidate = crypto.scryptSync(pin, salt, 32)
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'))
}

export function checkAdminPassword(password: string): boolean {
  const expected = env('ADMIN_PASSWORD')
  if (!expected) return process.env.NODE_ENV !== 'production' && password === 'admin'
  const a = crypto.createHash('sha256').update(password).digest()
  const b = crypto.createHash('sha256').update(expected).digest()
  return crypto.timingSafeEqual(a, b)
}
