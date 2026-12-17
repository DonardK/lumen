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
  if (entry.title !== parsedTitle) return true
  if (expectSeries && entry.kind !== 'series') return true
  return false
}

module.exports = {
  repairEntry,
  torrentNameFromCachePath,
  needsMetadata,
}
