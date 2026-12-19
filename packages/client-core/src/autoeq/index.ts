import type { ParametricEqualizerProfileInput, ParametricFilter, ParametricFilterType } from '@squirmy/contracts'
import { AUTOEQ_RIGS, AUTOEQ_ROWS, AUTOEQ_SOURCES } from './data.js'

export type AutoEqForm = 'over-ear' | 'in-ear' | 'earbud'

export type AutoEqEntry = {
  /** Stable identifier derived from source, rig, and model name. */
  id: string
  /** Headphone or IEM model name (e.g. "Sennheiser HD 650"). */
  name: string
  /** Measurement author or lab (e.g. "oratory1990", "crinacle", "Rtings"). */
  source: string
  /** Optional rig detail when a source uses multiple measurement rigs (e.g. "GRAS 43AG-7"). */
  rig: string | null
  /** Normalized form factor. */
  form: AutoEqForm
  /** Recommended preamp gain in dB (typically negative). */
  preampDb: number
  /** Parametric biquad filters. */
  filters: ParametricFilter[]
}

export type AutoEqSearchOptions = {
  form?: AutoEqForm | 'all'
  limit?: number
}

type IndexedRow = {
  id: string
  index: number
  name: string
  searchName: string
  compactName: string
  searchAll: string
  sourceIdx: number
  rigIdx: number
  form: AutoEqForm
  sourceRank: number
  rigRank: number
  preampDb: number
  rawFilters: string
}

type AutoEqIndex = {
  rows: IndexedRow[]
  byId: Map<string, IndexedRow>
  rigDetails: (string | null)[]
  featuredByForm: Map<AutoEqForm | 'all', IndexedRow[]>
}

/** Lower score = higher priority when multiple rigs measured the same headphone. */
const SOURCE_PRIORITY: Readonly<Record<string, number>> = {
  oratory1990: 0,
  crinacle: 1,
  'Headphone.com Legacy': 2,
  'Super Review': 3,
  Kuulokenurkka: 4,
  HypetheSonics: 5,
  Rtings: 6,
  Innerfidelity: 7,
  ToneDeafMonk: 8,
  Jaytiss: 9,
  'Hi End Portable': 10,
}

function rigPriority(rig: string): number {
  if (/5128/i.test(rig)) return 0
  if (/GRAS/i.test(rig)) return 1
  if (/4620/i.test(rig)) return 2
  if (/HMS/i.test(rig)) return 3
  if (/EARS/i.test(rig)) return 5
  if (/711/i.test(rig)) return 4
  return 2
}

function parseForm(rig: string): AutoEqForm {
  if (/in-ear/i.test(rig)) return 'in-ear'
  if (/earbud/i.test(rig)) return 'earbud'
  return 'over-ear'
}

function rigDetail(rig: string): string | null {
  const stripped = rig.replace(/\s*(over-ear|in-ear|earbud)\s*$/i, '').trim()
  return stripped || null
}

function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function compact(value: string): string {
  return value.replace(/\s+/g, '')
}

const FEATURED_MODELS = [
  'Apple AirPods Pro 2',
  'Apple AirPods Max',
  'Sony WH-1000XM5',
  'Sony WH-1000XM4',
  'Sennheiser HD 650',
  'Sennheiser HD 600',
  'Bose QuietComfort Ultra Headphones',
  'Beyerdynamic DT 770 Pro 250 Ohm',
  'Audio-Technica ATH-M50x',
  'Moondrop Chu II',
  'Truthear x Crinacle ZERO:RED',
  'Samsung Galaxy Buds2 Pro',
]

const MAX_SEARCH_LIMIT = 200

let cachedIndex: AutoEqIndex | null = null

function ensureIndex(): AutoEqIndex {
  if (cachedIndex) return cachedIndex
  const sourceNorm = AUTOEQ_SOURCES.map(normalize)
  const sourceRanks = AUTOEQ_SOURCES.map(source => SOURCE_PRIORITY[source] ?? 20)
  const rigNorm = AUTOEQ_RIGS.map(normalize)
  const rigForms = AUTOEQ_RIGS.map(parseForm)
  const rigRanks = AUTOEQ_RIGS.map(rigPriority)
  const rigDetails = AUTOEQ_RIGS.map(rigDetail)

  const lines = AUTOEQ_ROWS ? AUTOEQ_ROWS.split('\n') : []
  const rows: IndexedRow[] = []
  const byId = new Map<string, IndexedRow>()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const parts = line.split('\t')
    if (parts.length < 5) continue
    const name = parts[0]!
    const sourceIdx = Number(parts[1])
    const rigIdx = Number(parts[2])
    const preampDb = Number(parts[3])
    const rawFilters = parts[4]!
    const searchName = normalize(name)
    const compactName = compact(searchName)
    const searchAll = `${searchName} ${sourceNorm[sourceIdx] ?? ''} ${rigNorm[rigIdx] ?? 'over ear'}`
    const id = `${sourceIdx}:${rigIdx}:${name}`
    const row: IndexedRow = {
      id,
      index: i,
      name,
      searchName,
      compactName,
      searchAll,
      sourceIdx,
      rigIdx,
      form: rigForms[rigIdx] ?? 'over-ear',
      sourceRank: sourceRanks[sourceIdx] ?? 20,
      rigRank: rigRanks[rigIdx] ?? 2,
      preampDb: Number.isFinite(preampDb) ? preampDb : 0,
      rawFilters,
    }
    rows.push(row)
    if (!byId.has(id)) byId.set(id, row)
  }
  cachedIndex = { rows, byId, rigDetails, featuredByForm: new Map() }
  return cachedIndex
}

function featuredRows(index: AutoEqIndex, form: AutoEqForm | 'all'): IndexedRow[] {
  const cached = index.featuredByForm.get(form)
  if (cached) return cached
  const { rows } = index
  const picks: IndexedRow[] = []
  const seen = new Set<string>()
  for (const model of FEATURED_MODELS) {
    const target = normalize(model)
    let best: IndexedRow | undefined
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!
      if (form !== 'all' && row.form !== form) continue
      if (row.searchName !== target && !row.searchName.startsWith(`${target} `)) continue
      if (!best || row.sourceRank < best.sourceRank || (row.sourceRank === best.sourceRank && row.rigRank < best.rigRank)) {
        best = row
      }
    }
    if (best && !seen.has(best.name)) {
      seen.add(best.name)
      picks.push(best)
    }
    if (picks.length >= MAX_SEARCH_LIMIT) break
  }
  if (picks.length < MAX_SEARCH_LIMIT) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!
      if (form !== 'all' && row.form !== form) continue
      if (row.sourceRank > 1 || seen.has(row.name)) continue
      seen.add(row.name)
      picks.push(row)
      if (picks.length >= MAX_SEARCH_LIMIT) break
    }
  }
  index.featuredByForm.set(form, picks)
  return picks
}

const CODE_TO_TYPE: Record<string, ParametricFilterType> = {
  P: 'peaking',
  L: 'lowshelf',
  H: 'highshelf',
}

function decodeFilters(raw: string): ParametricFilter[] {
  const filters: ParametricFilter[] = []
  for (const part of raw.split(';')) {
    if (!part) continue
    const type = CODE_TO_TYPE[part[0]!]
    if (!type) continue
    const nums = part.slice(1).split(',')
    if (nums.length < 3) continue
    const frequencyHz = Number(nums[0])
    const gainDb = Number(nums[1])
    const q = Number(nums[2])
    if (Number.isFinite(frequencyHz) && Number.isFinite(gainDb) && Number.isFinite(q)) {
      filters.push({ type, frequencyHz, gainDb, q })
    }
  }
  return filters
}

function materialize(row: IndexedRow, rigDetails: readonly (string | null)[]): AutoEqEntry {
  const source = AUTOEQ_SOURCES[row.sourceIdx] ?? 'AutoEq'
  const rig = rigDetails[row.rigIdx] ?? null
  return {
    id: row.id,
    name: row.name,
    source,
    rig,
    form: row.form,
    preampDb: row.preampDb,
    filters: decodeFilters(row.rawFilters),
  }
}

/** Total number of headphone presets in the bundled AutoEq catalog. */
export function autoEqCount(): number {
  return ensureIndex().rows.length
}

/** Look up one entry by its `AutoEqEntry.id`. */
export function getAutoEqEntry(id: string): AutoEqEntry | null {
  const index = ensureIndex()
  const row = index.byId.get(id)
  return row ? materialize(row, index.rigDetails) : null
}

/**
 * Searches the AutoEq catalog with token and compact matching (e.g. "hd650", "xm5",
 * "airpods pro") and ranks exact/prefix matches and higher-confidence rigs first.
 */
export function searchAutoEq(query: string, options: AutoEqSearchOptions = {}): AutoEqEntry[] {
  const index = ensureIndex()
  const { rows, rigDetails } = index
  const form = options.form ?? 'all'
  const limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, options.limit ?? 40))
  const normalized = normalize(query)
  if (!normalized) {
    return featuredRows(index, form).slice(0, limit).map(row => materialize(row, rigDetails))
  }

  const tokens = normalized.split(' ').filter(Boolean)
  const compactQuery = compact(normalized)
  const scored: { row: IndexedRow; score: number }[] = []

  for (const row of rows) {
    if (form !== 'all' && row.form !== form) continue

    let matched = true
    let score = 0

    // Fast path: check if compact query matches directly (handles "hd650" → "hd 650", "xm5" → "1000xm5").
    const compactMatch = compactQuery.length >= 2 && row.compactName.includes(compactQuery)
    for (const token of tokens) {
      if (row.searchName.includes(token)) {
        if (row.searchName === token) score -= 80
        else if (row.searchName.startsWith(`${token} `) || row.searchName.startsWith(token)) score -= 40
        else if (row.searchName.includes(` ${token} `) || row.searchName.endsWith(` ${token}`)) score -= 30
        else score -= 15
      } else if (row.compactName.includes(token)) {
        score -= 12
      } else if (row.searchAll.includes(token)) {
        score -= 5
      } else {
        matched = false
        break
      }
    }

    if (!matched && !compactMatch) continue

    if (row.searchName === normalized) score -= 500
    else if (row.compactName === compactQuery) score -= 450
    else if (row.searchName.startsWith(normalized)) score -= 220
    else if (row.compactName.startsWith(compactQuery)) score -= 180
    else if (row.searchName.includes(normalized)) score -= 120
    else if (compactMatch) score -= 80

    // Favor trusted measurement sources & modern rigs, and shorter exact model names over long pad variants.
    score += row.sourceRank * 4 + row.rigRank * 2 + Math.min(30, Math.abs(row.searchName.length - normalized.length) * 0.4)
    scored.push({ row, score })
  }

  scored.sort((a, b) => a.score - b.score || a.row.name.localeCompare(b.row.name))
  return scored.slice(0, limit).map(item => materialize(item.row, rigDetails))
}

const GENERIC_OUTPUT_WORDS = new Set([
  'headphones', 'headphone', 'headset', 'earbuds', 'earphones', 'audio', 'bluetooth',
  'stereo', 'hands', 'free', 'ag', 'usb', 'dac', 'speakers', 'speaker', 'default',
  'system', 'built', 'in', 'internal', 'external', 'output', 'device', 'iphone', 'ipad',
  'macbook', 'imac', 'mac', 'mini', 'studio', 'display', 'pro', 'max', 'plus', 'ultra',
  'air', 'carplay', 'hdmi', 'receiver', 'homepod', 'tv', 'line', 'out', 'realtek',
])

const NON_HEADPHONE_OUTPUT = /\b(speakers?|built[- ]?in|internal|macbook|imac|homepod|carplay|hdmi|display audio|receiver)\b/i

/**
 * Cleans an OS audio output label (e.g. `"Isaac’s AirPods Pro (Bluetooth)"` → `"AirPods Pro"`)
 * and returns matching AutoEq presets, or an empty array when the output is generic or not headphones.
 */
export function suggestAutoEqForOutput(outputName: string | null | undefined, limit = 5): { query: string; matches: AutoEqEntry[] } {
  if (!outputName || NON_HEADPHONE_OUTPUT.test(outputName)) return { query: '', matches: [] }
  const cleaned = outputName
    // Strip possessive prefixes like "Isaac's AirPods Pro" or "Alex’s WH-1000XM5".
    .replace(/^[^'’\s]{1,32}['’]s\s+/i, '')
    // Strip parenthetical transport suffixes like "(Bluetooth)", "(Hands-Free AG Audio)", "(USB-C)".
    .replace(/\s*\([^)]*\)/g, ' ')
    // Strip trailing transport/role qualifiers.
    .replace(/\b(hands[- ]?free|stereo|bluetooth|usb[- ]?c?|audio|headset|output)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const normalized = normalize(cleaned)
  if (!normalized) return { query: '', matches: [] }
  const meaningful = normalized.split(' ').filter(token => token.length >= 2 && !GENERIC_OUTPUT_WORDS.has(token))
  if (meaningful.length === 0) return { query: '', matches: [] }

  const query = cleaned
  const matches = searchAutoEq(query, { limit })
  if (matches.length > 0) return { query, matches }

  // Fallback: retry with only the non-generic tokens when extra vendor words caused a miss.
  const narrowed = meaningful.join(' ')
  if (narrowed !== normalized) {
    const fallbackMatches = searchAutoEq(narrowed, { limit })
    if (fallbackMatches.length > 0) return { query: narrowed, matches: fallbackMatches }
  }
  return { query, matches: [] }
}

/** Human-readable attribution for an AutoEq entry (e.g. `"oratory1990 · over-ear"`). */
export function autoEqSourceLabel(entry: Pick<AutoEqEntry, 'source' | 'rig' | 'form'>): string {
  return entry.rig ? `${entry.source} (${entry.rig}) · ${entry.form}` : `${entry.source} · ${entry.form}`
}

/** Converts an AutoEq catalog entry into a valid `ParametricEqualizerProfileInput`. */
export function autoEqToProfileInput(entry: AutoEqEntry, name = entry.name): ParametricEqualizerProfileInput {
  const trimmedName = name.trim().slice(0, 60) || entry.name.slice(0, 60)
  const source = `AutoEq · ${autoEqSourceLabel(entry)}`.slice(0, 80)
  return {
    name: trimmedName,
    mode: 'parametric',
    preampDb: Math.max(-24, Math.min(12, entry.preampDb)),
    filters: entry.filters.map(filter => ({ ...filter })),
    source,
  }
}
