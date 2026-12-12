/**
 * Read a setting, forgiving how it was pasted into a dashboard: surrounding
 * whitespace, matching quotes ('…' or "…", as in .env files) and a copied
 * "NAME=" prefix are removed. Returns undefined when unset or empty.
 */
export function env(name: string): string | undefined {
  let v = process.env[name]
  if (v === undefined) return undefined
  v = v.trim()
  if (v.startsWith(`${name}=`)) v = v.slice(name.length + 1).trim()
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) v = v.slice(1, -1).trim()
  return v === '' ? undefined : v
}
