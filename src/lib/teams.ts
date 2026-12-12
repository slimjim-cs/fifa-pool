/**
 * Team-name normalisation and flags. Different Odds API endpoints (and
 * different bookmakers) don't always spell national teams the same way.
 */

const ALIASES: Record<string, string> = {
  usa: 'united states',
  'united states of america': 'united states',
  us: 'united states',
  'korea republic': 'south korea',
  'republic of korea': 'south korea',
  korea: 'south korea',
  'korea dpr': 'north korea',
  'ir iran': 'iran',
  'cote divoire': 'ivory coast',
  'czech republic': 'czechia',
  turkiye: 'turkey',
  'bosnia herzegovina': 'bosnia and herzegovina',
  'cape verde islands': 'cape verde',
  'cabo verde': 'cape verde',
  'dr congo': 'congo dr',
  'democratic republic of congo': 'congo dr',
  'republic of ireland': 'ireland',
  'trinidad tobago': 'trinidad and tobago',
  holland: 'netherlands',
  'china pr': 'china',
}

export function normalizeTeam(name: string): string {
  const n = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  return ALIASES[n] ?? n
}

export function sameTeam(a: string, b: string): boolean {
  return normalizeTeam(a) === normalizeTeam(b)
}

/** Odds API sometimes lists knockout fixtures before the teams are known. */
export function isPlaceholderTeam(name: string): boolean {
  return !name.trim() || /\b(winner|loser|runner|group [a-l]\b|tbd|tbc|to be|qualifier|3rd|2nd|1st|place)\b/i.test(name)
}

const ISO: Record<string, string> = {
  argentina: 'AR', australia: 'AU', austria: 'AT', algeria: 'DZ', albania: 'AL', angola: 'AO',
  belgium: 'BE', bolivia: 'BO', brazil: 'BR', 'burkina faso': 'BF', bahrain: 'BH',
  'bosnia and herzegovina': 'BA', benin: 'BJ', botswana: 'BW', canada: 'CA', chile: 'CL',
  china: 'CN', colombia: 'CO', 'costa rica': 'CR', croatia: 'HR', cameroon: 'CM',
  'cape verde': 'CV', comoros: 'KM', 'congo dr': 'CD', curacao: 'CW', czechia: 'CZ', cuba: 'CU',
  denmark: 'DK', ecuador: 'EC', egypt: 'EG', 'el salvador': 'SV', 'equatorial guinea': 'GQ',
  finland: 'FI', france: 'FR', gabon: 'GA', georgia: 'GE', germany: 'DE', ghana: 'GH',
  greece: 'GR', guatemala: 'GT', guinea: 'GN', haiti: 'HT', honduras: 'HN', hungary: 'HU',
  iceland: 'IS', india: 'IN', indonesia: 'ID', iran: 'IR', iraq: 'IQ', ireland: 'IE',
  israel: 'IL', italy: 'IT', 'ivory coast': 'CI', jamaica: 'JM', japan: 'JP', jordan: 'JO',
  kenya: 'KE', kuwait: 'KW', kyrgyzstan: 'KG', lebanon: 'LB', mali: 'ML', mauritania: 'MR',
  mexico: 'MX', morocco: 'MA', mozambique: 'MZ', netherlands: 'NL', 'new zealand': 'NZ',
  nigeria: 'NG', 'north korea': 'KP', 'north macedonia': 'MK', norway: 'NO', oman: 'OM',
  palestine: 'PS', panama: 'PA', paraguay: 'PY', peru: 'PE', poland: 'PL', portugal: 'PT',
  qatar: 'QA', romania: 'RO', 'saudi arabia': 'SA', senegal: 'SN', serbia: 'RS',
  slovakia: 'SK', slovenia: 'SI', 'south africa': 'ZA', 'south korea': 'KR', spain: 'ES',
  sudan: 'SD', sweden: 'SE', switzerland: 'CH', syria: 'SY', tajikistan: 'TJ', tanzania: 'TZ',
  thailand: 'TH', 'trinidad and tobago': 'TT', tunisia: 'TN', turkey: 'TR', uganda: 'UG',
  ukraine: 'UA', 'united arab emirates': 'AE', uae: 'AE', 'united states': 'US', uruguay: 'UY',
  uzbekistan: 'UZ', venezuela: 'VE', vietnam: 'VN', zambia: 'ZM', zimbabwe: 'ZW',
}

const SUBDIVISIONS: Record<string, string> = {
  england: '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
  scotland: '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
  wales: '\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}',
}

export function flag(team: string): string {
  const n = normalizeTeam(team)
  if (SUBDIVISIONS[n]) return SUBDIVISIONS[n]
  const iso = ISO[n]
  if (!iso) return '' // clubs and unknown teams: no flag
  return String.fromCodePoint(...[...iso].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
}
