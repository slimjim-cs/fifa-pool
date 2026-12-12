import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // PGlite ships WebAssembly; keep it (and pg) out of the server bundle.
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
}

export default nextConfig
