const { stripSeriesMarkers } = require('./episodes')

function normalized(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function repairTitle(title, series) {
  if (typeof title !== 'string') return title
  let next = title.replace(/[\s\-–:]+$/, '').trim()
  if (series) next = stripSeriesMarkers(next).replace(/[\s\-–:]+$/, '').trim()
  return next || title
}

function repairDuration(duration, progress) {
  const length = Number(duration)
  const watched = Number(progress)
  if (!Number.isFinite(length) || length < 0) return 0
  if (length > 0 && (length < 60 || length < watched - 5)) return 0
  return length
}

function repairEntry(entry) {
  const next = { ...(entry || {}) }
  for (const key of Object.keys(next)) {
    const value = next[key]
    if (typeof value === 'number' && (!Number.isFinite(value) || value < 0)) next[key] = 0
  }
  next.title = repairTitle(next.title, next.kind === 'series')
  next.durationSeconds = repairDuration(next.durationSeconds, next.progressSeconds)
  if (next.episodeProgress && typeof next.episodeProgress === 'object') {
    const map = {}
    for (const key of Object.keys(next.episodeProgress)) {
      const item = next.episodeProgress[key]
      if (!item || typeof item !== 'object') continue
      const progress = Number(item.progressSeconds)
      map[key] = {
        progressSeconds: Number.isFinite(progress) && progress > 0 ? progress : 0,
        durationSeconds: repairDuration(item.durationSeconds, progress),
      }
    }
    next.episodeProgress = map
  }
  return next
}

function torrentNameFromCachePath(cachePath) {
  const raw = typeof cachePath === 'string' ? cachePath : ''
  const base = raw.split(/[/\\]/).pop() || ''
  return base.replace(/ - [a-fA-F0-9]{8}$/, '')
}

function needsMetadata(entry, parsedTitle, expectSeries = false) {
  if (!entry || !entry.posterUrl) return true
  if (expectSeries && entry.kind !== 'series') return true
  // A title from TMDB, or a release name with no title of its own, is final.
  if (entry.tmdbId || !parsedTitle) return false
  return normalized(entry.title) !== normalized(parsedTitle)
}

module.exports = {
  repairEntry,
  torrentNameFromCachePath,
  needsMetadata,
}
