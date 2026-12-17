const fs = require('fs')
const zlib = require('zlib')

function codedEpisode(text) {
  const name = String(text || '')
  const coded = [...name.matchAll(/S(\d{1,2})[\s._-]*E(\d{1,3})/gi)].pop()
  if (coded) return { season: Number(coded[1]), episode: Number(coded[2]) }
  const cross = [...name.matchAll(/\b(\d{1,2})x(\d{1,3})\b/gi)].pop()
  if (cross) return { season: Number(cross[1]), episode: Number(cross[2]) }
  const short = [...name.matchAll(/(?:^|[\s._-])E(\d{1,3})(?=$|[\s._-])/gi)].pop()
  if (short) return { season: 0, episode: Number(short[1]) }
  return { season: 0, episode: 0 }
}

function subtitleQueryForFile({ fileName, torrentName, context }) {
  const saved = context || {}
  const fromFile = codedEpisode(fileName)
  const named = fromFile.episode ? fromFile : codedEpisode(torrentName)
  const series = saved.kind === 'series' || named.episode > 0
  const season = named.season || (series ? Number(saved.season) || 0 : 0)
  const episode = named.episode
  if (series && !(season > 0 && episode > 0)) return null
  return {
    tmdbId: saved.tmdbId || null,
    title: saved.title || '',
    year: saved.year || 0,
    season: series ? season : 0,
    episode: series ? episode : 0,
    kind: series ? 'series' : saved.kind || 'movie',
    releaseName: fileName || torrentName || '',
  }
}

const RELEASE_TAGS = [
  [/2160p|\b4k\b|\buhd\b/, '2160'],
  [/1080p/, '1080'],
  [/720p/, '720'],
  [/480p/, '480'],
  [/web[\s._-]*dl|\bwebdl\b/, 'webdl'],
  [/webrip/, 'webrip'],
  [/blu[\s._-]*ray|\bbluray\b|\bbdrip\b/, 'bluray'],
  [/\bamzn\b|\bamazon\b/, 'amzn'],
  [/\bx265\b|\bhevc\b/, 'x265'],
  [/\bx264\b|\bh[\s._-]?264\b/, 'x264'],
]

const TAG_CONFLICTS = [
  ['1080', '720'],
  ['1080', '2160'],
  ['1080', '480'],
  ['720', '2160'],
  ['720', '480'],
  ['webdl', 'webrip'],
  ['webdl', 'bluray'],
  ['webrip', 'bluray'],
  ['x265', 'x264'],
]

function releaseTags(name) {
  const text = String(name || '').toLowerCase()
  const found = new Set()
  for (const [pattern, tag] of RELEASE_TAGS) {
    if (pattern.test(text)) found.add(tag)
  }
  return found
}

function releaseScore(videoName, candidateName, downloadCount) {
  const video = releaseTags(videoName)
  const candidate = releaseTags(candidateName)
  let score = Math.log10((Number(downloadCount) || 0) + 10)
  for (const tag of video) {
    if (candidate.has(tag)) score += 20
  }
  for (const [left, right] of TAG_CONFLICTS) {
    if (
      (video.has(left) && candidate.has(right)) ||
      (video.has(right) && candidate.has(left))
    ) {
      score -= 30
    }
  }
  return score
}

function releaseEpisode(attributes) {
  const feature = attributes.feature_details || {}
  const fromName = codedEpisode(`${attributes.release || ''} ${(attributes.files || [])[0]?.file_name || ''}`)
  return {
    season: Number(feature.season_number) || fromName.season || 0,
    episode: Number(feature.episode_number) || fromName.episode || 0,
  }
}

function pickSubtitleFile(items, query) {
  const wantedSeason = Number(query?.season) || 0
  const wantedEpisode = Number(query?.episode) || 0
  let best = null
  let bestScore = -Infinity
  for (const item of items || []) {
    const attributes = item?.attributes || item || {}
    const language = String(attributes.language || '').toLowerCase()
    if (language && language !== 'en' && language !== 'eng') continue
    if (attributes.foreign_parts_only || attributes.machine_translated || attributes.ai_translated) {
      continue
    }
    if (wantedEpisode > 0) {
      const release = releaseEpisode(attributes)
      if (release.episode > 0 && release.episode !== wantedEpisode) continue
      if (wantedSeason > 0 && release.season > 0 && release.season !== wantedSeason) continue
      if (!release.episode && !query?.allowUnnumbered) continue
    }
    const file = (attributes.files || [])[0]
    if (!file || !Number.isFinite(Number(file.file_id))) continue
    const described = `${attributes.release || ''} ${file.file_name || ''}`
    let score = releaseScore(query?.releaseName, described, attributes.download_count)
    if (attributes.hearing_impaired) score -= 1000
    if (score > bestScore) {
      best = { fileId: Number(file.file_id), name: file.file_name || '' }
      bestScore = score
    }
  }
  return best
}

function searchUrl(query) {
  if (!query) return null
  if (query.kind === 'series' && !(query.season > 0 && query.episode > 0)) return null
  const url = new URL('https://api.opensubtitles.com/api/v1/subtitles')
  url.searchParams.set('languages', 'en')
  url.searchParams.set('order_by', 'download_count')
  url.searchParams.set('order_direction', 'desc')
  if (query.season > 0 && query.episode > 0 && query.tmdbId) {
    url.searchParams.set('parent_tmdb_id', String(query.tmdbId))
    url.searchParams.set('season_number', String(query.season))
    url.searchParams.set('episode_number', String(query.episode))
    return url
  }
  if (query.kind === 'series') return null
  if (query.tmdbId) {
    url.searchParams.set('tmdb_id', String(query.tmdbId))
    url.searchParams.set('type', 'movie')
    return url
  }
  if (query.title) url.searchParams.set('query', query.title)
  if (query.year) url.searchParams.set('year', String(query.year))
  return url
}

function hashSearchUrl(query) {
  if (!query?.moviehash) return null
  const url = new URL('https://api.opensubtitles.com/api/v1/subtitles')
  url.searchParams.set('languages', 'en')
  url.searchParams.set('moviehash', query.moviehash)
  if (query.moviebytesize) url.searchParams.set('moviebytesize', String(query.moviebytesize))
  return url
}

function movieHash(filePath, expectedLength) {
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.size < 65536) return null
  if (expectedLength && stat.size !== Number(expectedLength)) return null
  const chunk = 65536
  const fd = fs.openSync(filePath, 'r')
  try {
    const head = Buffer.alloc(chunk)
    const tail = Buffer.alloc(chunk)
    if (fs.readSync(fd, head, 0, chunk, 0) < chunk) return null
    if (fs.readSync(fd, tail, 0, chunk, stat.size - chunk) < chunk) return null
    let hash = BigInt(stat.size)
    const mask = 0xffffffffffffffffn
    for (const buf of [head, tail]) {
      for (let index = 0; index < chunk; index += 8) {
        hash = (hash + buf.readBigUInt64LE(index)) & mask
      }
    }
    return { hash: hash.toString(16).padStart(16, '0'), size: stat.size }
  } catch {
    return null
  } finally {
    fs.closeSync(fd)
  }
}

function unzipEntries(buffer) {
  const entries = []
  let offset = 0
  while (
    offset + 30 <= buffer.length &&
    buffer[offset] === 0x50 &&
    buffer[offset + 1] === 0x4b &&
    buffer[offset + 2] === 0x03 &&
    buffer[offset + 3] === 0x04
  ) {
    const method = buffer.readUInt16LE(offset + 8)
    const compressed = buffer.readUInt32LE(offset + 18)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString('utf8')
    const dataStart = nameStart + nameLength + extraLength
    const data = buffer.subarray(dataStart, dataStart + compressed)
    let content = null
    if (method === 0) content = Buffer.from(data)
    else if (method === 8) {
      try {
        content = zlib.inflateRawSync(data)
      } catch {
        content = null
      }
    }
    if (content) entries.push({ name, content })
    offset = dataStart + compressed
  }
  return entries
}

function unzipFirst(buffer, episode = 0) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || [])
  if (bytes.length < 30 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return bytes
  const entries = unzipEntries(bytes).filter((entry) => /\.(srt|vtt|ass|ssa)$/i.test(entry.name))
  const pool = entries.length ? entries : unzipEntries(bytes)
  if (!pool.length) return bytes
  if (episode > 0) {
    const match = pool.find((entry) => codedEpisode(entry.name).episode === episode)
    if (match) return match.content
    const named = pool.filter((entry) => codedEpisode(entry.name).episode > 0)
    if (named.length) return Buffer.from('')
  }
  return pool[0].content
}

async function fetchEnglishSubtitle(query, apiKey, fetchImpl = globalThis.fetch) {
  const attempts = []
  const hashed = hashSearchUrl(query)
  if (hashed) attempts.push({ url: hashed, allowUnnumbered: true })
  const listed = searchUrl(query)
  if (listed) attempts.push({ url: listed, allowUnnumbered: false })
  if (!apiKey || !attempts.length || (!query?.tmdbId && !query?.title && !query?.moviehash)) return ''
  const headers = {
    'Api-Key': apiKey,
    'User-Agent': 'Lumen v0.1.0',
    Accept: 'application/json',
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    for (const attempt of attempts) {
      const found = await fetchImpl(attempt.url, { headers, signal: controller.signal })
      if (!found.ok) continue
      const body = await found.json()
      const choice = pickSubtitleFile(body.data, {
        ...query,
        allowUnnumbered: attempt.allowUnnumbered,
      })
      if (!choice) continue
      const download = await fetchImpl('https://api.opensubtitles.com/api/v1/download', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id: choice.fileId }),
        signal: controller.signal,
      })
      if (!download.ok) continue
      const payload = await download.json()
      if (!payload.link) continue
      const file = await fetchImpl(payload.link, { signal: controller.signal })
      if (!file.ok) continue
      const bytes = Buffer.from(await file.arrayBuffer())
      const text = unzipFirst(bytes, Number(query.episode) || 0).toString('utf8')
      if (text.includes('-->') || text.includes('WEBVTT')) return text
    }
    return ''
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
  }
}

module.exports = {
  fetchEnglishSubtitle,
  movieHash,
  pickSubtitleFile,
  searchUrl,
  subtitleQueryForFile,
  unzipFirst,
}
