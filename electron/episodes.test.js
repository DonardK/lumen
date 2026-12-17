const assert = require('node:assert/strict')
const test = require('node:test')
const {
  isSeriesRelease,
  presentVideos,
  seasonFromRelease,
  stripSeriesMarkers,
  withEpisodeTitles,
} = require('./episodes')

test('strips season markers that sit in front of the year', () => {
  assert.equal(stripSeriesMarkers('Invincible Season 1 S01'), 'Invincible')
  assert.equal(stripSeriesMarkers('The Boys S04E01'), 'The Boys')
  assert.equal(stripSeriesMarkers('The Thing'), 'The Thing')
})

test('recognizes a season pack and ignores a movie that merely contains the word season', () => {
  assert.equal(isSeriesRelease('Invincible.Season.1.S01.2021.1080p'), true)
  assert.equal(seasonFromRelease('Invincible.Season.1.S01.2021.1080p'), 1)
  assert.equal(isSeriesRelease('Season of the Witch 2011'), false)
  assert.equal(isSeriesRelease('The.Thing.1982.REMASTERED'), false)
})

test('labels a season pack by episode instead of the shared folder name', () => {
  const folder = 'Invincible (2021) Season 1 S01 (1080p WEB-DL x265 HEVC 10bit)'
  const result = presentVideos(folder, [
    { index: 4, name: `${folder}/Invincible.S01E03.mkv`, length: 900_000_000 },
    { index: 1, name: `${folder}/Invincible.S01E01.mkv`, length: 1_100_000_000 },
    { index: 2, name: `${folder}/Invincible.S01E02.mkv`, length: 800_000_000 },
    { index: 9, name: `${folder}/sample.mkv`, length: 40_000_000 },
  ])
  assert.equal(result.kind, 'series')
  assert.equal(result.season, 1)
  assert.equal(result.needsSelection, true)
  assert.equal(result.suggestedFileIndex, 1)
  assert.deepEqual(
    result.files.map((file) => file.label),
    ['S1 E1', 'S1 E2', 'S1 E3'],
  )
  assert.deepEqual(
    result.files.map((file) => file.episode),
    [1, 2, 3],
  )
})

test('reads episode numbers that are buried at the end of a long release name', () => {
  const result = presentVideos('Invincible Season 1', [
    {
      index: 0,
      name: 'Invincible (2021) Season 1 S01 (1080p WEB-DL x265 HEVC 10bit) E01.mkv',
      length: 900_000_000,
    },
    {
      index: 1,
      name: 'Invincible (2021) Season 1 S01 (1080p WEB-DL x265 HEVC 10bit) E02.mkv',
      length: 940_000_000,
    },
  ])
  assert.deepEqual(
    result.files.map((file) => file.label),
    ['S1 E1', 'S1 E2'],
  )
})

test('numbers plain files inside a season folder', () => {
  const result = presentVideos('Invincible Season 1 S01', [
    { index: 1, name: 'Invincible Season 1/02.mkv', length: 800_000_000 },
    { index: 0, name: 'Invincible Season 1/01.mkv', length: 900_000_000 },
  ])
  assert.equal(result.kind, 'series')
  assert.deepEqual(
    result.files.map((file) => [file.episode, file.label]),
    [
      [1, 'S1 E1'],
      [2, 'S1 E2'],
    ],
  )
})

test('keeps a movie with two similar cuts from being called a series', () => {
  const result = presentVideos('Dune.2021.1080p', [
    { index: 0, name: 'Dune.2021.Theatrical.mkv', length: 1_000_000_000 },
    { index: 1, name: 'Dune.2021.Extended.mkv', length: 1_200_000_000 },
  ])
  assert.equal(result.kind, 'movie')
  assert.equal(result.needsSelection, true)
  assert.equal(result.files[0].label, 'Dune 2021 Extended')
  assert.equal(result.files[0].episode, undefined)
})

test('reads 1x02 style names', () => {
  const result = presentVideos('Show', [
    { index: 0, name: 'Show.1x02.mkv', length: 500_000_000 },
    { index: 1, name: 'Show.1x01.mkv', length: 500_000_000 },
  ])
  assert.deepEqual(
    result.files.map((file) => file.label),
    ['S1 E1', 'S1 E2'],
  )
})

test('appends TMDB episode titles and skips placeholder names', () => {
  const files = [
    { index: 0, name: 'a.mkv', length: 1, season: 1, episode: 1, label: 'S1 E1' },
    { index: 1, name: 'b.mkv', length: 1, season: 1, episode: 2, label: 'S1 E2' },
  ]
  const labeled = withEpisodeTitles(files, [
    { episode: 1, title: "It's About Time" },
    { episode: 2, title: 'Episode 2' },
  ])
  assert.equal(labeled[0].label, "S1 E1 · It's About Time")
  assert.equal(labeled[1].label, 'S1 E2')
})
