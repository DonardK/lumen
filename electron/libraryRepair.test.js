const assert = require('node:assert/strict')
const test = require('node:test')
const { needsMetadata, repairEntry, torrentNameFromCachePath } = require('./libraryRepair')

test('zeroes sub-minute durations from the real library', () => {
  const first = repairEntry({ title: 'A', durationSeconds: 1.043, progressSeconds: 31, year: 2025 })
  const second = repairEntry({ title: 'B', durationSeconds: 1.56, progressSeconds: 20 })
  assert.equal(first.durationSeconds, 0)
  assert.equal(first.progressSeconds, 31)
  assert.equal(first.year, 2025)
  assert.equal(second.durationSeconds, 0)
  assert.equal(second.progressSeconds, 20)
})

test('zeroes a duration that sits behind the saved progress', () => {
  const entry = repairEntry({ durationSeconds: 90, progressSeconds: 100, title: 'Kept' })
  assert.equal(entry.durationSeconds, 0)
  assert.equal(entry.title, 'Kept')
})

test('keeps a real runtime', () => {
  const entry = repairEntry({ durationSeconds: 5400, progressSeconds: 31 })
  assert.equal(entry.durationSeconds, 5400)
  assert.equal(entry.progressSeconds, 31)
})

test('clamps negative and NaN numbers to 0', () => {
  const entry = repairEntry({
    durationSeconds: -4,
    progressSeconds: Number.NaN,
    year: -1,
    fileIndex: Number.NaN,
    title: 'A',
  })
  assert.equal(entry.durationSeconds, 0)
  assert.equal(entry.progressSeconds, 0)
  assert.equal(entry.year, 0)
  assert.equal(entry.fileIndex, 0)
  assert.equal(entry.title, 'A')
})

test('does not mutate the original entry', () => {
  const entry = { durationSeconds: 1.043, progressSeconds: 31, posterUrl: '' }
  const repaired = repairEntry(entry)
  assert.equal(entry.durationSeconds, 1.043)
  assert.equal(repaired.durationSeconds, 0)
  assert.notEqual(repaired, entry)
})

test('reads the torrent name from a windows cache folder', () => {
  const name = torrentNameFromCachePath(
    'C:\\Users\\cache\\Freakier Friday 2025 1080p WEB HEVC x265 BONE.mkv - a1b2c3d4',
  )
  assert.equal(name, 'Freakier Friday 2025 1080p WEB HEVC x265 BONE.mkv')
})

test('reads the torrent name from a posix cache folder', () => {
  const name = torrentNameFromCachePath(
    '/tmp/torrent-cache/The.Thing.1982.REMASTERED.1080p.BluRay.6CH.ShAaNiG.mkv - DEADBEEF',
  )
  assert.equal(name, 'The.Thing.1982.REMASTERED.1080p.BluRay.6CH.ShAaNiG.mkv')
})

test('leaves a cache folder alone when it has no hash suffix', () => {
  assert.equal(torrentNameFromCachePath('C:\\cache\\Movie Name'), 'Movie Name')
  assert.equal(torrentNameFromCachePath(''), '')
  assert.equal(torrentNameFromCachePath(undefined), '')
})

test('zeroes a one-second episode duration without dropping the watch position', () => {
  const entry = repairEntry({
    durationSeconds: 2700,
    progressSeconds: 40,
    episodeProgress: {
      3: { progressSeconds: 31, durationSeconds: 1.04 },
      4: { progressSeconds: 120, durationSeconds: 1440 },
    },
  })
  assert.equal(entry.episodeProgress[3].durationSeconds, 0)
  assert.equal(entry.episodeProgress[3].progressSeconds, 31)
  assert.equal(entry.episodeProgress[4].durationSeconds, 1440)
})

test('needs metadata when the poster is missing or the title disagrees', () => {
  assert.equal(needsMetadata({ title: 'Friday', posterUrl: '' }, 'Friday'), true)
  assert.equal(needsMetadata({ title: 'Friday' }, 'Friday'), true)
  assert.equal(needsMetadata({ title: 'Friday DC', posterUrl: 'https://img' }, 'Friday'), true)
  assert.equal(needsMetadata({ title: 'Friday', posterUrl: 'https://img' }, 'Friday'), false)
  assert.equal(needsMetadata(null, 'Friday'), true)
  assert.equal(
    needsMetadata({ title: 'Invincible', posterUrl: 'https://img', kind: 'movie' }, 'Invincible', true),
    true,
  )
  assert.equal(
    needsMetadata({ title: 'Invincible', posterUrl: 'https://img', kind: 'series' }, 'Invincible', true),
    false,
  )
})

test('a TMDB title is not refetched on every launch', () => {
  const show = { title: 'Ted Lasso', posterUrl: 'https://img', tmdbId: 97546, kind: 'series' }
  assert.equal(needsMetadata(show, 'Ted', true), false)
  const movie = { title: '(500) Days of Summer', posterUrl: 'https://img', tmdbId: 19913 }
  assert.equal(needsMetadata(movie, '500 Days of Summer'), false)
  assert.equal(needsMetadata({ title: 'Monster Class', posterUrl: 'https://img' }, ''), false)
})

test('repair removes a trailing dash and a season from series titles', () => {
  assert.equal(repairEntry({ title: 'Invincible -', kind: 'series' }).title, 'Invincible')
  assert.equal(repairEntry({ title: 'Monster Class Season 1', kind: 'series' }).title, 'Monster Class')
  assert.equal(repairEntry({ title: 'Season 1', kind: 'series' }).title, 'Season 1')
  assert.equal(repairEntry({ title: 'Ted 2', kind: 'movie' }).title, 'Ted 2')
})
