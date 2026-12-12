import type { Metadata, Viewport } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import { after } from 'next/server'
import { Suspense } from 'react'
import { logout } from './actions'
import { NavLinks } from '@/components/client'
import { currentPlayer, isAdmin } from '@/lib/auth'
import { getDb } from '@/lib/db'
import { maybeTick } from '@/lib/engine/tick'
import { getOddsApi } from '@/lib/odds-api'
import './globals.css'

const sans = Geist({ variable: '--font-sans', subsets: ['latin'] })
const mono = Geist_Mono({ variable: '--font-mono', subsets: ['latin'] })

export const metadata: Metadata = {
  title: 'Football Pool',
  description: 'A private betting pool for international football tournaments',
  manifest: '/manifest.json',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'Pool' },
}

export const viewport: Viewport = { themeColor: '#0b1121', width: 'device-width', initialScale: 1, viewportFit: 'cover' }

const LINKS = [
  { href: '/', label: 'Home' },
  { href: '/picks', label: 'Match picks' },
  { href: '/champion', label: 'Champion tokens' },
  { href: '/standings', label: 'Standings' },
  { href: '/rules', label: 'Rules' },
]

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [me, admin] = await Promise.all([currentPlayer(), isAdmin()])

  // Page views keep the pool moving between scheduled runs (rate-limited, after the response is sent).
  after(async () => {
    try {
      await maybeTick({ db: await getDb(), api: getOddsApi(), cooldownMinutes: 5 })
    } catch (err) {
      console.error('background sync failed', err)
    }
  })

  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <nav className="nav">
          <a href="/" className="brand">⚽ Pool</a>
          <Suspense>
            <NavLinks links={admin ? [...LINKS, { href: '/admin', label: 'Admin' }] : LINKS} />
          </Suspense>
          <div className="nav-user">
            {me ? (
              <>
                <span>{me.name}</span>
                <form action={logout}>
                  <button className="btn link small">Sign out</button>
                </form>
              </>
            ) : (
              <a href="/login" className="btn small">Sign in</a>
            )}
          </div>
        </nav>
        <main className="main">{children}</main>
      </body>
    </html>
  )
}
