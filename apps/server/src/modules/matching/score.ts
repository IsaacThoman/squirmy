/**
 * Scores MusicBrainz releases against a group of files. Pure: no database, no network.
 *
 * Files are assigned to tracks one to one, preferring pairs whose disc and track numbers
 * agree, then by title and duration, so missing, extra and reordered tracks all work.
 * The score is a weighted mean of the parts in `MatchScoreBreakdown`; parts the files say
 * nothing about are left out and the remaining weights renormalized.
 */
import type { MatchCandidate, MatchScoreBreakdown } from '@squirmy/contracts'
import { matchKey } from '../../lib/text.js'
import type { MbRelease, MbTrack } from '../metadata/musicbrainz.js'

/** One file as the matcher sees it. */
export type FileEvidence = {
  id: string
  title: string | null
  artist: string | null
  disc: number | null
  track: number | null
  /** Null when unknown. */
  durationMs: number | null
  /** Recordings the file is known to be, from its tags or its fingerprint. */
  recordingMbids: string[]
}

/**
 * What a group of files says. `album` mode scores a whole release against an album;
 * `track` mode scores one loose file against the track it fits, ignoring the rest of the
 * release.
 */
export type GroupEvidence = {
  mode: 'album' | 'track'
  artist: string | null
  album: string | null
  year: number | null
  files: FileEvidence[]
}

export type TrackPair = { fileId: string; disc: number; position: number; similarity: number }

export type Evaluation = {
  score: number
  breakdown: MatchScoreBreakdown
  /** Assigned files, in release order. */
  pairs: TrackPair[]
  /** Files that fit no track. */
  extraFileIds: string[]
}

type FlatTrack = MbTrack & { disc: number; index: number }

/** Weights of the breakdown parts. They sum to 1 in each mode. */
export const weights = {
  album: { tracks: 0.3, files: 0.15, coverage: 0.2, title: 0.15, artist: 0.15, year: 0.05 },
  track: { tracks: 0.6, files: 0.15, coverage: 0, title: 0, artist: 0.25, year: 0 },
} as const

/** Pairs below this similarity are never assigned… */
const minPairSimilarity = 0.3
/** …unless disc and track number agree, which carries files with useless titles. */
const minPositionedSimilarity = 0.1
/** Added when ordering pairs when disc and track number agree. */
const positionBonus = 0.15
/** Share of a pair's part of the score that is disc and track number agreement. */
const positionWeight = 0.1
/** Durations this close agree fully; the agreement falls linearly to zero at `durationZeroMs`. */
const durationFullMs = 3_000
const durationZeroMs = 15_000
/** Comparisons on a shortened form of a title ("Album (Deluxe)" → "Album") count this much. */
const variantFactor = 0.9
/** Video media are not something a folder of audio files can cover. */
const videoFormat = /dvd|blu-ray|vhs|laserdisc|hd-dvd/i

type Variant = { text: string; codes: Uint32Array }

let levBuffer = new Int32Array(256)

function ensureLevBuffer(size: number): Int32Array {
  if (levBuffer.length < size) {
    let next = levBuffer.length
    while (next < size) next *= 2
    levBuffer = new Int32Array(next)
  }
  return levBuffer
}

function toCodePoints(value: string): Uint32Array {
  const len = value.length
  let hasSurrogate = false
  for (let i = 0; i < len; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdfff) {
      hasSurrogate = true
      break
    }
  }
  if (!hasSurrogate) {
    const out = new Uint32Array(len)
    for (let i = 0; i < len; i++) out[i] = value.charCodeAt(i)
    return out
  }
  const points: number[] = []
  for (let i = 0; i < len; i++) {
    const cp = value.codePointAt(i)!
    points.push(cp)
    if (cp > 0xffff) i++
  }
  return Uint32Array.from(points)
}

/**
 * Banded edit distance with a reusable Int32Array row buffer. Returns exact distance when
 * it is at most `maxDist`, or `maxDist + 1` once every path exceeds `maxDist`.
 */
function levenshteinBounded(a: Uint32Array, b: Uint32Array, maxDist: number): number {
  if (maxDist < 0) return 1
  let start = 0
  let aEnd = a.length
  let bEnd = b.length
  while (start < aEnd && start < bEnd && a[start] === b[start]) start++
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--
    bEnd--
  }
  let n = aEnd - start
  let m = bEnd - start
  if (n === 0) return m
  if (m === 0) return n
  if (maxDist === 0) return 1
  let s1 = a
  let s2 = b
  if (m > n) {
    s1 = b
    s2 = a
    const tmp = n
    n = m
    m = tmp
  }
  if (n - m > maxDist) return maxDist + 1
  const inf = maxDist + 1
  const buf = ensureLevBuffer(m + 1)
  const initLimit = m < maxDist ? m : maxDist
  for (let j = 0; j <= initLimit; j++) buf[j] = j
  for (let i = 1; i <= n; i++) {
    const ai = s1[start + i - 1]!
    const jMin = i - maxDist > 1 ? i - maxDist : 1
    const jMax = i + maxDist < m ? i + maxDist : m
    if (jMin > jMax) return inf
    if (jMax > i - 1 + maxDist) buf[jMax] = inf
    let prevDiag: number
    let prevLeft: number
    if (jMin === 1) {
      prevDiag = i - 1
      prevLeft = i
      buf[0] = i
    } else {
      prevDiag = buf[jMin - 1]!
      prevLeft = inf
    }
    let rowMin = inf
    for (let j = jMin; j <= jMax; j++) {
      const up = buf[j]!
      let val = up + 1
      const left = prevLeft + 1
      if (left < val) val = left
      const sub = ai === s2[start + j - 1]! ? prevDiag : prevDiag + 1
      if (sub < val) val = sub
      buf[j] = val
      prevDiag = up
      prevLeft = val
      if (val < rowMin) rowMin = val
    }
    if (rowMin > maxDist) return inf
  }
  return buf[m]!
}

function ratioBounded(a: Variant, b: Variant, minRatio: number): number {
  if (a.text === b.text) return 1
  const longest = a.codes.length >= b.codes.length ? a.codes.length : b.codes.length
  if (longest === 0 || minRatio >= 1) return 0
  const maxDist = Math.min(longest - 1, Math.floor(longest * (1 - minRatio) + 1e-9))
  if (maxDist < 0) return 0
  const diff = a.codes.length - b.codes.length
  if (diff > maxDist || -diff > maxDist) return 0
  const dist = levenshteinBounded(a.codes, b.codes, maxDist)
  return dist > maxDist ? 0 : 1 - dist / longest
}

/** The full key plus shortened forms: without bracketed parts, and before a subtitle separator. */
function variants(value: string): Variant[] {
  const text = value.normalize('NFKC')
  const bare = text.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
  const head = text.split(/\s[-–—/]\s|:\s|\s(?:feat|ft)\.?\s/i)[0] ?? text
  const keys = [...new Set([matchKey(text), matchKey(bare), matchKey(head)])].filter(Boolean)
  return keys.map((key) => ({ text: key, codes: toCodePoints(key) }))
}

function textSimilarityVariants(left: readonly Variant[], right: readonly Variant[], floor = 0): number {
  if (left.length === 0 || right.length === 0) return 0
  let best = ratioBounded(left[0]!, right[0]!, floor)
  // Shortened forms are scaled by `variantFactor`, so none can beat a primary score >= `variantFactor`.
  if (best >= variantFactor || floor >= variantFactor) return best
  for (let i = 0; i < left.length; i++) {
    const x = left[i]!
    for (let j = i === 0 ? 1 : 0; j < right.length; j++) {
      const target = best > floor ? best : floor
      if (target >= variantFactor) return best
      const score = ratioBounded(x, right[j]!, target / variantFactor) * variantFactor
      if (score > best) {
        best = score
        if (best >= variantFactor) return best
      }
    }
  }
  return best
}

/**
 * 0..1 similarity of two names on their `matchKey`: edit distance, with a little less
 * credit for agreeing only once bracketed parts or subtitles are dropped, so
 * "Get Lucky (feat. Pharrell Williams)" is close to "Get Lucky".
 */
export function textSimilarity(a: string, b: string): number {
  return textSimilarityVariants(variants(a), variants(b))
}

/** 1 within three seconds, falling linearly to 0 at fifteen; null when either is unknown. */
export function durationSimilarity(a: number | null, b: number | null): number | null {
  if (!a || !b) return null
  const difference = Math.abs(a - b)
  if (difference <= durationFullMs) return 1
  return Math.max(0, 1 - (difference - durationFullMs) / (durationZeroMs - durationFullMs))
}

/** 1 for the same year, falling to 0 five years apart; null when either is unknown. */
export function yearSimilarity(a: number | null, b: number | null): number | null {
  if (!a || !b) return null
  return Math.max(0, 1 - Math.abs(a - b) / 5)
}

/** A file against one track: title (or a recording id the file is known to be) and duration. */
export function pairSimilarity(file: FileEvidence, track: MbTrack): number {
  const known = file.recordingMbids.includes(track.recording.mbid)
  const title = known ? 1 : file.title ? Math.max(textSimilarity(file.title, track.title), textSimilarity(file.title, track.recording.title)) : null
  const duration = durationSimilarity(file.durationMs, track.durationMs ?? track.recording.durationMs)
  // Without a title, a duration alone is weak evidence: many songs are four minutes long.
  if (title === null) return duration === null ? 0 : duration * 0.5
  if (duration === null) return title
  return title * 0.7 + duration * 0.3
}

type PreparedFile = {
  file: FileEvidence
  titleVariants: Variant[] | null
  recordingMbids: ReadonlySet<string> | null
}

type PreparedTrack = {
  track: FlatTrack
  durationMs: number | null
  titleVariants: Variant[]
  recordingTitleVariants: Variant[] | null
}

function pairSimilarityPrepared(file: PreparedFile, track: PreparedTrack, minSimilarity = 0): number {
  const known = file.recordingMbids !== null && file.recordingMbids.has(track.track.recording.mbid)
  const duration = durationSimilarity(file.file.durationMs, track.durationMs)
  if (known) return duration === null ? 1 : 0.7 + duration * 0.3
  if (file.titleVariants === null) return duration === null ? 0 : duration * 0.5
  const minTitle = minSimilarity <= 0 ? 0 : duration === null ? minSimilarity : (minSimilarity - duration * 0.3) / 0.7
  if (minTitle > 1 + 1e-9) return 0
  const floor = minTitle > 1e-9 ? minTitle - 1e-9 : 0
  let title = textSimilarityVariants(file.titleVariants, track.titleVariants, floor)
  if (track.recordingTitleVariants !== null && title < 1) {
    const secondFloor = title > floor ? title : floor
    const recTitle = textSimilarityVariants(file.titleVariants, track.recordingTitleVariants, secondFloor)
    if (recTitle > title) title = recTitle
  }
  return duration === null ? title : title * 0.7 + duration * 0.3
}

function artistSimilarity(tagged: string, release: Pick<MbTrack, 'artistCredit' | 'artistName'>): number {
  const first = release.artistCredit[0]?.name
  const taggedVariants = variants(tagged)
  const primary = textSimilarityVariants(taggedVariants, variants(release.artistName))
  return Math.max(primary, first ? textSimilarityVariants(taggedVariants, variants(first)) * variantFactor : 0)
}

function flatten(release: MbRelease): FlatTrack[] {
  const audio = release.mediums.filter((medium) => !videoFormat.test(medium.format ?? ''))
  const mediums = audio.length > 0 ? audio : release.mediums
  let index = 0
  return mediums.flatMap((medium) => medium.tracks.map((track) => ({ ...track, disc: medium.position, index: ++index })))
}

function positionAgrees(file: FileEvidence, track: FlatTrack): boolean {
  if (file.track === null) return false
  if (file.disc !== null) return file.disc === track.disc && file.track === track.position
  // Untagged discs: either per-disc numbering on the first disc, or numbering across discs.
  return (track.disc === 1 && file.track === track.position) || file.track === track.index
}

/** One-to-one assignment: the best remaining pair first, position agreement breaking ties. */
function assign(files: FileEvidence[], tracks: FlatTrack[]) {
  if (files.length === 0 || tracks.length === 0) return []

  const preparedFiles: PreparedFile[] = files.map((file) => ({
    file,
    titleVariants: file.title ? variants(file.title) : null,
    recordingMbids: file.recordingMbids.length > 0 ? new Set(file.recordingMbids) : null,
  }))
  const preparedTracks: PreparedTrack[] = tracks.map((track) => ({
    track,
    durationMs: track.durationMs ?? track.recording.durationMs,
    titleVariants: variants(track.title),
    recordingTitleVariants: track.recording.title === track.title ? null : variants(track.recording.title),
  }))

  // Index tracks by disc/position so positioned candidates are found in O(1).
  const byDiscPos = new Map<string, PreparedTrack[]>()
  const byDisc1Pos = new Map<number, PreparedTrack[]>()
  for (const pt of preparedTracks) {
    const key = `${pt.track.disc}:${pt.track.position}`
    const bucket = byDiscPos.get(key)
    if (bucket) bucket.push(pt)
    else byDiscPos.set(key, [pt])
    if (pt.track.disc === 1) {
      const d1 = byDisc1Pos.get(pt.track.position)
      if (d1) d1.push(pt)
      else byDisc1Pos.set(pt.track.position, [pt])
    }
  }

  // Any positioned pair with rank = similarity + positionBonus > 1 strictly outranks every
  // unpositioned pair (whose rank is at most 1). Resolve those in O(N) first so clean and
  // mostly-ordered albums avoid the O(N × M) cross-product.
  const highPositioned: { file: FileEvidence; track: FlatTrack; similarity: number; rank: number }[] = []
  const lockMinSim = 1 - positionBonus
  for (const pf of preparedFiles) {
    const fileTrack = pf.file.track
    if (fileTrack === null) continue
    let matches: PreparedTrack[] | undefined
    if (pf.file.disc !== null) {
      matches = byDiscPos.get(`${pf.file.disc}:${fileTrack}`)
    } else {
      const d1 = byDisc1Pos.get(fileTrack)
      const byIdx = fileTrack >= 1 && fileTrack <= preparedTracks.length ? preparedTracks[fileTrack - 1] : undefined
      if (d1 && byIdx) {
        if (d1.includes(byIdx)) matches = d1
        else {
          // Preserve ascending track.index order for exact tie-break parity.
          matches = [...d1, byIdx].sort((a, b) => a.track.index - b.track.index)
        }
      } else {
        matches = d1 ?? (byIdx ? [byIdx] : undefined)
      }
    }
    if (!matches) continue
    for (const pt of matches) {
      const similarity = pairSimilarityPrepared(pf, pt, lockMinSim)
      const rank = similarity + positionBonus
      if (rank > 1) highPositioned.push({ file: pf.file, track: pt.track, similarity, rank })
    }
  }

  highPositioned.sort((a, b) => b.rank - a.rank)
  const usedFiles = new Set<string>()
  const usedTracks = new Set<number>()
  const pairs: { file: FileEvidence; track: FlatTrack; similarity: number }[] = []
  for (const candidate of highPositioned) {
    if (usedFiles.has(candidate.file.id) || usedTracks.has(candidate.track.index)) continue
    usedFiles.add(candidate.file.id)
    usedTracks.add(candidate.track.index)
    pairs.push(candidate)
  }

  const remainingFiles = usedFiles.size === 0 ? preparedFiles : preparedFiles.filter((pf) => !usedFiles.has(pf.file.id))
  const remainingTracks = usedTracks.size === 0 ? preparedTracks : preparedTracks.filter((pt) => !usedTracks.has(pt.track.index))
  if (remainingFiles.length > 0 && remainingTracks.length > 0) {
    const candidates: { file: FileEvidence; track: FlatTrack; similarity: number; rank: number }[] = []
    for (const pf of remainingFiles) {
      for (const pt of remainingTracks) {
        const positioned = positionAgrees(pf.file, pt.track)
        const threshold = positioned ? minPositionedSimilarity : minPairSimilarity
        const similarity = pairSimilarityPrepared(pf, pt, threshold)
        if (similarity < threshold) continue
        candidates.push({ file: pf.file, track: pt.track, similarity, rank: similarity + (positioned ? positionBonus : 0) })
      }
    }
    candidates.sort((a, b) => b.rank - a.rank)
    for (const candidate of candidates) {
      if (usedFiles.has(candidate.file.id) || usedTracks.has(candidate.track.index)) continue
      usedFiles.add(candidate.file.id)
      usedTracks.add(candidate.track.index)
      pairs.push(candidate)
    }
  }

  return pairs.sort((a, b) => a.track.index - b.track.index)
}

/** Scores `release` against the evidence. */
export function evaluate(evidence: GroupEvidence, release: MbRelease): Evaluation {
  const tracks = flatten(release)
  const pairs = assign(evidence.files, tracks)
  const assigned = new Set(pairs.map((pair) => pair.file.id))
  const fileCount = evidence.files.length

  // A file numbered where the track sits earns a little, so the edition with the files'
  // disc layout beats a one-medium pressing of the same songs.
  // A loose file's track number belongs to wherever it came from, so it is not compared.
  const pairScore = (pair: (typeof pairs)[number]) => (pair.file.track === null || evidence.mode === 'track'
    ? pair.similarity
    : pair.similarity * (1 - positionWeight) + (positionAgrees(pair.file, pair.track) ? positionWeight : 0))
  const trackPart = pairs.length === 0 ? 0 : pairs.reduce((sum, pair) => sum + pairScore(pair), 0) / pairs.length
  // Weighted by fit, so files forced onto the wrong album's tracks do not count as covered.
  const fitted = pairs.reduce((sum, pair) => sum + pair.similarity, 0)
  const filesPart = fileCount === 0 ? 0 : fitted / fileCount
  let breakdown: MatchScoreBreakdown
  if (evidence.mode === 'album') {
    const title = evidence.album
      ? Math.max(textSimilarity(evidence.album, release.title), textSimilarity(evidence.album, release.releaseGroup.title) * variantFactor)
      : null
    const releaseYear = yearSimilarity(evidence.year, release.year)
    const firstYear = yearSimilarity(evidence.year, release.releaseGroup.year)
    breakdown = {
      tracks: trackPart,
      files: filesPart,
      coverage: tracks.length === 0 ? 0 : fitted / tracks.length,
      title,
      artist: evidence.artist ? artistSimilarity(evidence.artist, release) : null,
      year: releaseYear === null && firstYear === null ? null : Math.max(releaseYear ?? 0, (firstYear ?? 0) * 0.8),
    }
  } else {
    // A loose track is compared with the artist of the track it landed on.
    const landed = pairs[0]?.track
    breakdown = {
      tracks: trackPart,
      files: filesPart,
      coverage: null,
      title: null,
      artist: evidence.artist ? artistSimilarity(evidence.artist, landed ?? release) : null,
      year: null,
    }
  }

  const weight = weights[evidence.mode]
  let total = 0
  let sum = 0
  for (const part of Object.keys(weight) as (keyof typeof weight)[]) {
    const value = breakdown[part]
    if (value === null || weight[part] === 0) continue
    total += value * weight[part]
    sum += weight[part]
  }
  return {
    score: sum === 0 ? 0 : total / sum,
    breakdown,
    pairs: pairs.map((pair) => ({ fileId: pair.file.id, disc: pair.track.disc, position: pair.track.position, similarity: pair.similarity })),
    extraFileIds: evidence.files.filter((file) => !assigned.has(file.id)).map((file) => file.id),
  }
}

/** Medium formats as one string: "CD", "2×CD", "CD + DVD-Video". */
export function formatSummary(release: Pick<MbRelease, 'media'>): string | null {
  const counts = new Map<string, number>()
  for (const medium of release.media) counts.set(medium.format ?? 'Unknown', (counts.get(medium.format ?? 'Unknown') ?? 0) + 1)
  if (counts.size === 0) return null
  return [...counts].map(([format, count]) => (count > 1 ? `${count}×${format}` : format)).join(' + ')
}

/** The release and its evaluation in the shape reviews store and the API returns. */
export function toCandidate(release: MbRelease, evaluation: Evaluation): MatchCandidate {
  const byPosition = new Map(evaluation.pairs.map((pair) => [`${pair.disc}:${pair.position}`, pair]))
  return {
    releaseMbid: release.mbid,
    releaseGroupMbid: release.releaseGroup.mbid,
    title: release.title,
    artistCredit: release.artistName,
    date: release.date,
    country: release.country,
    status: release.status,
    format: formatSummary(release),
    label: release.labels[0]?.name ?? null,
    catalogNumber: release.labels[0]?.catalogNumber ?? null,
    barcode: release.barcode,
    disambiguation: release.disambiguation,
    trackCount: release.trackCount,
    discCount: release.mediums.length,
    score: evaluation.score,
    breakdown: evaluation.breakdown,
    tracks: release.mediums.flatMap((medium) => medium.tracks.map((track) => {
      const pair = byPosition.get(`${medium.position}:${track.position}`)
      return {
        disc: medium.position,
        position: track.position,
        title: track.title,
        durationMs: track.durationMs,
        fileId: pair?.fileId ?? null,
        similarity: pair?.similarity ?? null,
      }
    })),
    extraFileIds: evaluation.extraFileIds,
  }
}

export type ScoredRelease = { release: MbRelease; evaluation: Evaluation }

/** Formats files are most often ripped or bought from. */
export const preferredFormat = /^(cd|digital media)$/i

/** Digital releases: preferred over CDs on a same-day tie so editions match stores and clean covers. */
export const digitalFormat = /^digital media$/i

/** Sorts earlier dates first, and a full date before a bare year or month within it. */
export function dateOrder(date: string | null): string {
  return date ? `${date}-99-99`.slice(0, 10) : '9999'
}

/**
 * Best first. Near-equal scores (many pressings share a track list) fall back to official
 * releases, CDs and digital releases, the earliest date, a digital release over a CD out
 * the same day, then the MBID so the order is stable.
 */
export function rank<T extends ScoredRelease>(candidates: T[]): T[] {
  const key = ({ release, evaluation }: T) => [
    -Math.round(evaluation.score * 1000),
    release.status === 'official' ? 0 : 1,
    release.media.length > 0 && release.media.every((medium) => preferredFormat.test(medium.format ?? '')) ? 0 : 1,
    dateOrder(release.date),
    release.media.length > 0 && release.media.every((medium) => digitalFormat.test(medium.format ?? '')) ? 0 : 1,
    release.mbid,
  ] as const
  return [...candidates].sort((a, b) => {
    const left = key(a)
    const right = key(b)
    for (let index = 0; index < left.length; index++) {
      if (left[index] !== right[index]) return left[index]! < right[index]! ? -1 : 1
    }
    return 0
  })
}
