const { stripSeriesMarkers } = require('./episodes')

const TAG_PATTERN =
  /\b(?:2160p|1080p|720p|576p|480p|360p|4k|uhd(?:[.-]?blu-?ray)?|hdr10\+?|hdr|sdr|10bit|8bit|x264|x265|h\.?\s?264|h\.?\s?265|hevc|av1|xvid|divx|web(?:-?dl|rip)?|bluray|blu-ray|bdrip|brrip|dvdrip|hdtv|hdrip|hdcam|remux|proper|repack|extended(?:[.\s-]+cut)?|unrated|theatrical|director'?s?(?:[.\s-]+cut)|imax|criterion|remastered|dc|dcu|complete|amzn|nf|dsnp|hmax|atvp|yts|rarbg|ettv|eztv|galaxyrg|tgx|ddp?\d{0,2}|dts(?:-hd)?|truehd|atmos|aac\d{0,2}|flac\d{0,2}|ac3|eac3|6ch|2ch|multi|subs|internal)\b/gi

function textBefore(name, index) {
  return name
    .slice(0, index)
    .replace(/\s*\($/, '')
    .replace(/[\s-]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function chooseYear(name) {
  const maxYear = new Date().getFullYear() + 1
  const pattern = /\b((?:19|20)\d{2})\b/g
  let chosen = null
  let match = pattern.exec(name)
  while (match) {
    const year = Number(match[1])
    // "2014-2023" is a range: the second year is not a title boundary.
    const inRange = /(?:19|20)\d{2}\s*-\s*$/.test(name.slice(0, match.index))
    if (year <= maxYear && !inRange) {
      const title = textBefore(name, match.index)
      if (title) chosen = { title, year }
    }
    match = pattern.exec(name)
  }
  return chosen
}

function isReleaseGroup(token) {
  if (!/^[A-Za-z0-9]{2,}$/.test(token)) return false
  if (/^[A-Z0-9]{2,}$/.test(token)) return true
  return /[a-z]/.test(token) && /[A-Z]/.test(token.slice(1))
}

function stripTags(name) {
  let next = name.replace(/\([^)]*\)/g, ' ')
  const tagged = next.replace(TAG_PATTERN, ' ')
  const hadTag = tagged !== next
  next = tagged.trim().replace(/\s*-\s*[A-Za-z0-9]+$/g, ' ')
  if (hadTag) {
    next = next.replace(/\s+([A-Za-z0-9]+)$/, (full, token) => (isReleaseGroup(token) ? ' ' : full))
  }
  return next.replace(/\s{2,}/g, ' ').trim()
}

function tidyTitle(title) {
  return stripSeriesMarkers(title).replace(/^[\s-]+|[\s-]+$/g, '').trim()
}

function softenCaps(title) {
  const text = String(title || '').trim()
  const letters = text.replace(/[^A-Za-z]+/g, '')
  if (letters.length < 2 || letters !== letters.toUpperCase()) return text
  return text
    .toLowerCase()
    .replace(/(^|[^a-z0-9'])([a-z])/g, (_full, sep, ch) => sep + ch.toUpperCase())
}

function parseTitleYear(filename) {
  const baseName = String(filename || '').split(/[/\\]/).pop() || String(filename || '')
  let name = baseName.replace(/\.[a-z0-9]{2,4}$/i, '')
  // Tracker prefixes such as "www.Torrenting.com - ".
  name = name.replace(/^\s*(?:www\.)?[a-z0-9-]+\.(?:com|org|net|me|to|re|cc|io|tv|xyz|se|ru|info)\s*-\s*/i, '')
  // Audio layouts like DDP5.1 must not leave a stray "1" once dots become spaces.
  name = name.replace(/(?<=[A-Za-z]{2,5}\d)\.\d(?!\d)/g, '')
  name = name.replace(/[._]+/g, ' ')
  name = name.replace(/\[[^\]]*]/g, ' ')
  const chosen = chooseYear(name)
  if (chosen) return { title: tidyTitle(chosen.title), year: chosen.year }
  const yearMatch = name.match(/\b((?:19|20)\d{2})\b/)
  const year = yearMatch ? Number(yearMatch[1]) : null
  if (yearMatch) {
    name = `${name.slice(0, yearMatch.index)} ${name.slice(yearMatch.index + yearMatch[0].length)}`
  }
  const stripped = stripTags(name)
  name = tidyTitle(stripped)
  // Only a season marker ("Season 1"): no title to look up.
  if (!name && stripSeriesMarkers(stripped) === '' && stripped) {
    return { title: '', year }
  }
  return {
    title: name || baseName,
    year,
  }
}

function tagsFor(genres, runtimeMinutes) {
  const names = (genres || []).map((genre) => String(genre.name || genre).toLowerCase())
  const tags = []
  if (names.includes('animation')) tags.push('animation')
  else tags.push('live-action')
  if (names.some((name) => name.includes('short')) || (runtimeMinutes > 0 && runtimeMinutes <= 20)) {
    tags.push('short')
  }
  return tags
}

function searchUrl(title, apiKey, year) {
  const search = new URL('https://api.themoviedb.org/3/search/movie')
  search.searchParams.set('api_key', apiKey)
  search.searchParams.set('query', title)
  search.searchParams.set('include_adult', 'false')
  if (year) search.searchParams.set('year', String(year))
  return search
}

function normalized(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

// TMDB ranks "Ted Lasso" above "ted" for the query "Ted". An exact name wins.
function bestHit(results, title) {
  const wanted = normalized(title)
  const exact = (results || []).find((hit) => normalized(hit.title || hit.name) === wanted)
  return exact || (results && results[0]) || null
}

function releaseYearOf(hit) {
  const raw = (hit && (hit.release_date || hit.first_air_date)) || ''
  return Number(String(raw).slice(0, 4))
}

function closestHit(results, year) {
  let best = null
  let bestDelta = Infinity
  for (const hit of results || []) {
    const release = releaseYearOf(hit)
    if (!release) continue
    const delta = Math.abs(release - year)
    if (delta < bestDelta) {
      best = hit
      bestDelta = delta
    }
  }
  if (best) return best
  return (results && results[0]) || null
}

async function lookupMovie(title, year, apiKey) {
  if (!apiKey || !title) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(searchUrl(title, apiKey, year), { signal: controller.signal })
    if (!response.ok) return null
    const body = await response.json()
    let hit = bestHit(body.results, title)
    if (!hit && year) {
      const retry = await fetch(searchUrl(title, apiKey), { signal: controller.signal })
      if (!retry.ok) return null
      const retryBody = await retry.json()
      hit = closestHit(retryBody.results, year)
    }
    if (!hit) return null

    let overview = hit.overview || ''
    let genre = ''
    let director = ''
    let tags = ['live-action']
    let runtimeMinutes = 0

    try {
      const detailUrl = new URL(`https://api.themoviedb.org/3/movie/${hit.id}`)
      detailUrl.searchParams.set('api_key', apiKey)
      detailUrl.searchParams.set('append_to_response', 'credits')
      const detailResponse = await fetch(detailUrl, { signal: controller.signal })
      if (detailResponse.ok) {
        const detail = await detailResponse.json()
        overview = detail.overview || overview
        genre = softenCaps(detail.genres?.[0]?.name || '')
        director = softenCaps(detail.credits?.crew?.find((person) => person.job === 'Director')?.name || '')
        runtimeMinutes = Number(detail.runtime) || 0
        tags = tagsFor(detail.genres, runtimeMinutes)
      }
    } catch {
      // Poster and title from search are enough when details fail.
    }

    const releaseYear = hit.release_date ? Number(String(hit.release_date).slice(0, 4)) : year
    return {
      title: softenCaps(hit.title || title),
      year: Number.isFinite(releaseYear) ? releaseYear : year,
      posterUrl: hit.poster_path ? `https://image.tmdb.org/t/p/w780${hit.poster_path}` : '',
      tmdbId: hit.id,
      overview,
      genre,
      director,
      tags,
      runtimeMinutes,
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function tvSearchUrl(title, apiKey, year) {
  const search = new URL('https://api.themoviedb.org/3/search/tv')
  search.searchParams.set('api_key', apiKey)
  search.searchParams.set('query', title)
  search.searchParams.set('include_adult', 'false')
  if (year) search.searchParams.set('first_air_date_year', String(year))
  return search
}

async function lookupShow(title, year, season, apiKey) {
  if (!apiKey || !title) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(tvSearchUrl(title, apiKey, year), { signal: controller.signal })
    if (!response.ok) return null
    const body = await response.json()
    let hit = bestHit(body.results, title)
    if (!hit && year) {
      const retry = await fetch(tvSearchUrl(title, apiKey), { signal: controller.signal })
      if (!retry.ok) return null
      const retryBody = await retry.json()
      hit = closestHit(retryBody.results, year)
    }
    if (!hit) return null

    let overview = hit.overview || ''
    let genre = ''
    let director = ''
    let tags = ['live-action']
    let runtimeMinutes = 0
    let episodes = []

    try {
      const detailUrl = new URL(`https://api.themoviedb.org/3/tv/${hit.id}`)
      detailUrl.searchParams.set('api_key', apiKey)
      const detailResponse = await fetch(detailUrl, { signal: controller.signal })
      if (detailResponse.ok) {
        const detail = await detailResponse.json()
        overview = detail.overview || overview
        genre = softenCaps(detail.genres?.[0]?.name || '')
        director = softenCaps(detail.created_by?.[0]?.name || '')
        runtimeMinutes = Number(detail.episode_run_time?.[0]) || 0
        tags = tagsFor(detail.genres, runtimeMinutes)
      }
    } catch {
      // Poster and title from search are enough when details fail.
    }

    if (season) {
      try {
        const seasonUrl = new URL(`https://api.themoviedb.org/3/tv/${hit.id}/season/${season}`)
        seasonUrl.searchParams.set('api_key', apiKey)
        const seasonResponse = await fetch(seasonUrl, { signal: controller.signal })
        if (seasonResponse.ok) {
          const seasonBody = await seasonResponse.json()
          episodes = (seasonBody.episodes || [])
            .map((episode) => ({
              episode: Number(episode.episode_number) || 0,
              title: softenCaps(episode.name || ''),
              runtimeMinutes: Number(episode.runtime) || 0,
            }))
            .filter((episode) => episode.episode > 0)
          const match = episodes.find((episode) => episode.runtimeMinutes > 0)
          if (match) runtimeMinutes = match.runtimeMinutes
        }
      } catch {
        // The show poster still works when the season request fails.
      }
    }

    const airYear = releaseYearOf(hit)
    return {
      title: softenCaps(hit.name || title),
      year: Number.isFinite(airYear) && airYear ? airYear : year,
      posterUrl: hit.poster_path ? `https://image.tmdb.org/t/p/w780${hit.poster_path}` : '',
      tmdbId: hit.id,
      overview,
      genre,
      director,
      tags,
      runtimeMinutes,
      season: season || null,
      episodes,
      kind: 'series',
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

module.exports = {
  parseTitleYear,
  lookupMovie,
  lookupShow,
}
