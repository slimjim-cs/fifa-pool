import crypto from 'node:crypto'

/** Same format as src/lib/auth.ts hashPin (that module is server-only, so scripts can't import it). */
export function hashPinForScripts(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex')
  return `${salt}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`
}
