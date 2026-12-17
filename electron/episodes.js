const REJECTED_INDEXES = new Set([480, 540, 576, 720])
const SIMILAR_SIZE_RATIO = 0.7

function basename(name) {
  return String(name || '').split(/[/\\]/).pop() || String(name || '')
}

function stem(name) {
  return basename(name).replace(/\.[a-z0-9]{2,4}$/i, '').trim()
}

function acceptIndex(value) {
  return value >= 1 && value <= 99 && !REJECTED_INDEXES.has(value)
}

function seasonFromRelease(name) {
  const text = String(name || '')
  const coded = text.match(/\bS(\d{1,2})[\s._-]*E\d{1,3}\b/i)
  if (coded) return Number(coded[1])
  const word = text.match(/\bseason[\s._-]*(\d{1,2})\b/i)
  if (word) return Number(word[1])
  const short = text.match(/\bS(\d{1,2})\b/i)
  if (short) return Number(short[1])
  return null
}

function isSeriesRelease(name) {
  const text = String(name || '')
  if (/\bS\d{1,2}[\s._-]*E\d{1,3}\b/i.test(text)) return true
  if (/\bseason[\s._-]*\d{1,2}\b/i.test(text)) return true
  if (/\b\d{1,2}x\d{1,3}\b/i.test(text)) return true
  if (/\bS\d{1,2}\b/i.test(text)) return true
  return false
}

function stripSeriesMarkers(title) {
  let next = String(title || '')
  next = next.replace(/\bS\d{1,2}[\s._-]*E\d{1,3}\b/gi, ' ')
  next = next.replace(/\b\d{1,2}x\d{1,3}\b/gi, ' ')
  next = next.replace(/\bseason[\s._-]*\d{1,2}\b/gi, ' ')
  next = next.replace(/\b(?:episode|ep)[\s._-]*\d{1,3}\b/gi, ' ')
  next = next.replace(/\bS\d{1,2}\b/gi, ' ')
  next = next.replace(/\bcomplete[\s._-]+(?:series|season)\b/gi, ' ')
  return next.replace(/\s{2,}/g, ' ').trim()
}

function readCodedEpisode(name) {
  const text = String(name || '')
  const coded = text.match(/\bS(\d{1,2})[\s._-]*E(\d{1,3})\b/i)
  if (coded) return { season: Number(coded[1]), episode: Number(coded[2]) }
  const cross = text.match(/\b(\d{1,2})x(\d{1,3})\b/i)
  if (cross) {
    const season = Number(cross[1])
    const episode = Number(cross[2])
    if (season >= 1 && season <= 50 && acceptIndex(episode)) {
      return { season, episode }
    }
  }
  const long = text.match(
    /\bseason[\s._-]*(\d{1,2})\b[\s\S]{0,40}?\b(?:episode|ep)[\s._-]*(\d{1,3})\b/i,
  )
  if (long) return { season: Number(long[1]), episode: Number(long[2]) }
  const word = text.match(/\b(?:episode|ep)[\s._-]*(\d{1,3})\b/i)
  if (word && acceptIndex(Number(word[1]))) {
    return { season: seasonFromRelease(text), episode: Number(word[1]) }
  }
  const short = text.match(/(?:^|[\s._-])E(\d{1,3})(?:[\s._-]|$)/i)
  if (short && acceptIndex(Number(short[1]))) {
    return { season: seasonFromRelease(text), episode: Number(short[1]) }
  }
  return { season: null, episode: null }
}

function looseIndex(fileName) {
  const base = stem(fileName)
  const only = base.match(/^(?:ep(?:isode)?[\s._-]*)?(\d{1,3})$/i)
  if (only && acceptIndex(Number(only[1]))) return Number(only[1])
  const leading = base.match(/^(?:ep(?:isode)?[\s._-]*)?(\d{1,3})[\s._-]+/i)
  if (leading && acceptIndex(Number(leading[1]))) return Number(leading[1])
  const wrapped = base.match(/\((\d{1,2})\)\s*$/)
  if (wrapped && acceptIndex(Number(wrapped[1]))) return Number(wrapped[1])
  const trailing = base.match(/[\s._-](\d{1,3})$/)
  if (trailing && acceptIndex(Number(trailing[1]))) return Number(trailing[1])
  return null
}

function friendlyBasename(fileName) {
  const base = stem(fileName).replace(/[._]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return base || 'Video'
}

function episodeCode(season, episode) {
  if (!episode) return ''
  if (season) return `S${season} E${episode}`
  return `Episode ${episode}`
}

function episodeLabel(identity, fileName) {
  const code = episodeCode(identity.season, identity.episode)
  if (code) return code
  return friendlyBasename(fileName)
}

function identifyFile(fileName, releaseName) {
  const coded = readCodedEpisode(fileName)
  const releaseSeries = isSeriesRelease(releaseName) || isSeriesRelease(fileName)
  const episode = coded.episode || (releaseSeries ? looseIndex(fileName) : null)
  const season = coded.season || seasonFromRelease(fileName) || seasonFromRelease(releaseName) || null
  return {
    season: episode || coded.season ? season : null,
    episode: episode || null,
  }
}

function annotateVideos(releaseName, videos) {
  return videos.map((video) => {
    const identity = identifyFile(video.name, releaseName)
    return {
      ...video,
      season: identity.season,
      episode: identity.episode,
      label: episodeLabel(identity, video.name),
    }
  })
}

function sortEpisodes(files) {
  return [...files].sort((a, b) => {
    const season = (a.season || 0) - (b.season || 0)
    if (season) return season
    const episode = (a.episode || 0) - (b.episode || 0)
    if (episode) return episode
    return a.index - b.index
  })
}

function toPublicFile(entry) {
  const file = {
    index: entry.index,
    name: entry.name,
    length: entry.length,
    label: entry.label || friendlyBasename(entry.name),
  }
  if (entry.season) file.season = entry.season
  if (entry.episode) file.episode = entry.episode
  return file
}

function presentVideos(releaseName, videos) {
  const annotated = annotateVideos(releaseName, videos).sort((a, b) => b.length - a.length)
  const episodes = annotated.filter((entry) => entry.episode)
  const series = episodes.length > 0 || isSeriesRelease(releaseName)
  const season = series
    ? seasonFromRelease(releaseName) || episodes.find((entry) => entry.season)?.season || null
    : null

  if (episodes.length >= 2) {
    const sorted = sortEpisodes(episodes)
    return {
      needsSelection: true,
      suggestedFileIndex: sorted[0].index,
      kind: 'series',
      season: season || sorted.find((entry) => entry.season)?.season || null,
      files: sorted.map(toPublicFile),
    }
  }

  const largest = annotated[0]
  const similar = annotated.filter((entry) => entry.length >= largest.length * SIMILAR_SIZE_RATIO)
  const needsSelection = similar.length > 1
  const chosen = needsSelection ? similar : [largest]
  return {
    needsSelection,
    suggestedFileIndex: largest.index,
    kind: series ? 'series' : 'movie',
    season,
    files: chosen.map(toPublicFile),
  }
}

function usableEpisodeTitle(title) {
  const text = String(title || '').trim()
  if (!text) return ''
  if (/^episode\s*\d+$/i.test(text)) return ''
  return text
}

function withEpisodeTitles(files, catalog) {
  const titles = new Map()
  for (const item of catalog || []) {
    const title = usableEpisodeTitle(item && item.title)
    if (item && item.episode && title) titles.set(Number(item.episode), title)
  }
  if (titles.size === 0) return files
  return files.map((file) => {
    const title = file.episode ? titles.get(Number(file.episode)) : ''
    if (!title) return file
    const code = file.label || episodeCode(file.season, file.episode) || friendlyBasename(file.name)
    if (code.includes(title)) return file
    return { ...file, label: `${code} · ${title}` }
  })
}

module.exports = {
  annotateVideos,
  episodeCode,
  isSeriesRelease,
  presentVideos,
  seasonFromRelease,
  sortEpisodes,
  stripSeriesMarkers,
  withEpisodeTitles,
}
