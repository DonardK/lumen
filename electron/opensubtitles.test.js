const assert = require('node:assert/strict')
const test = require('node:test')
const zlib = require('zlib')
const { pickSubtitleFile, searchUrl, subtitleQueryForFile, unzipFirst } = require('./opensubtitles')

test('prefers a full English subtitle over hearing-impaired and machine translated', () => {
  const choice = pickSubtitleFile([
    {
      attributes: {
        language: 'en',
        hearing_impaired: true,
        download_count: 5000,
        files: [{ file_id: 1, file_name: 'hi.srt' }],
      },
    },
    {
      attributes: {
        language: 'en',
        machine_translated: true,
        download_count: 9000,
        files: [{ file_id: 2, file_name: 'machine.srt' }],
      },
    },
    {
      attributes: {
        language: 'fr',
        download_count: 8000,
        files: [{ file_id: 3, file_name: 'french.srt' }],
      },
    },
    {
      attributes: {
        language: 'en',
        download_count: 1200,
        files: [{ file_id: 4, file_name: 'english.srt' }],
      },
    },
  ])
  assert.equal(choice.fileId, 4)
})

test('searches a movie by tmdb id and an episode by season', () => {
  const movie = searchUrl({ tmdbId: 1091, title: 'The Thing', year: 1982, kind: 'movie' })
  assert.match(movie.search, /tmdb_id=1091/)
  assert.match(movie.search, /type=movie/)
  assert.match(movie.search, /languages=en/)
  const episode = searchUrl({ tmdbId: 95557, season: 1, episode: 3, kind: 'series' })
  assert.match(episode.search, /parent_tmdb_id=95557/)
  assert.match(episode.search, /season_number=1/)
  assert.match(episode.search, /episode_number=3/)
  assert.equal(episode.search.includes('type=movie'), false)
})

test('episode 2 uses the file name, not the episode watched last', () => {
  const query = subtitleQueryForFile({
    fileName: 'Invincible (2021) - S01E02 - Here Goes Nothing.mkv',
    torrentName: 'Invincible Season 1',
    context: { kind: 'series', tmdbId: 95557, season: 1, episode: 1, title: 'Invincible' },
  })
  assert.equal(query.episode, 2)
  assert.equal(query.season, 1)
  assert.match(searchUrl(query).search, /episode_number=2/)
})

test('a series search without an episode number is refused', () => {
  const query = subtitleQueryForFile({
    fileName: 'episode.mkv',
    torrentName: 'Invincible',
    context: { kind: 'series', tmdbId: 95557, season: 1, episode: 1, title: 'Invincible' },
  })
  assert.equal(query, null)
  assert.equal(searchUrl({ kind: 'series', tmdbId: 95557, title: 'Invincible' }), null)
})

test('episode results from another show or episode are ignored', () => {
  const items = [
    {
      attributes: {
        language: 'en',
        download_count: 900,
        release: 'The Music Box Kid (Edward L. Cahn, 1960)',
        feature_details: { title: 'The Music Box Kid' },
        files: [{ file_id: 1, file_name: 'The Music Box Kid.srt' }],
      },
    },
    {
      attributes: {
        language: 'en',
        download_count: 600000,
        release: 'Invincible.S01E01',
        feature_details: { season_number: 1, episode_number: 1, title: "It's About Time" },
        files: [{ file_id: 2, file_name: 'Invincible.S01E01.srt' }],
      },
    },
    {
      attributes: {
        language: 'en',
        download_count: 1200,
        release: 'Invincible.S01E02',
        feature_details: { season_number: 1, episode_number: 2, title: 'Here Goes Nothing' },
        files: [{ file_id: 4, file_name: 'Invincible.S01E02.srt' }],
      },
    },
  ]
  assert.equal(pickSubtitleFile(items, { season: 1, episode: 2 }).fileId, 4)
})

test('a season pack name cannot override the episode in the file name', () => {
  const query = subtitleQueryForFile({
    fileName: 'Show.S01E02.mkv',
    torrentName: 'Show.S01E01-E08.1080p',
    context: { kind: 'series', tmdbId: 1, season: 1, episode: 1, title: 'Show' },
  })
  assert.equal(query.episode, 2)
})

test('prefers the subtitle that matches the release over the most downloaded cut', () => {
  const video =
    'Invincible (2021) - S01E02 - Here Goes Nothing (1080p WEB-DL x265 SAMPA).mkv'
  const choice = pickSubtitleFile(
    [
      {
        attributes: {
          language: 'en',
          download_count: 252007,
          release: 'Invincible.2021.S01E02.Here.Goes.Nothing.720p.AMZN.WEB-DL.DDP5.1.H.264-NTb',
          feature_details: { season_number: 1, episode_number: 2 },
          files: [{ file_id: 1, file_name: 'amzn.720p.srt' }],
        },
      },
      {
        attributes: {
          language: 'en',
          download_count: 13364,
          release: 'Invincible - S01E02 - Here Goes Nothing',
          feature_details: { season_number: 1, episode_number: 2 },
          files: [{ file_id: 4, file_name: 'Invincible - S01E02 - Here Goes Nothing.srt' }],
        },
      },
    ],
    { season: 1, episode: 2, releaseName: video },
  )
  assert.equal(choice.fileId, 4)
})

test('a season zip yields the requested episode, not the first file', () => {
  function stored(name, text) {
    const payload = Buffer.from(text)
    const nameBytes = Buffer.from(name)
    const header = Buffer.alloc(30)
    header.write('PK\x03\x04')
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(0, 8)
    header.writeUInt32LE(payload.length, 18)
    header.writeUInt32LE(payload.length, 22)
    header.writeUInt16LE(nameBytes.length, 26)
    return Buffer.concat([header, nameBytes, payload])
  }
  const zip = Buffer.concat([
    stored('Show.S01E01.en.srt', 'episode one'),
    stored('Show.S01E02.en.srt', 'episode two'),
  ])
  assert.equal(unzipFirst(zip, 2).toString('utf8'), 'episode two')
  assert.equal(unzipFirst(zip, 3).toString('utf8'), '')
})

test('inflates a stored zip subtitle', () => {
  const text = '1\n00:00:01,000 --> 00:00:02,000\nHello\n'
  const payload = Buffer.from(text)
  const name = Buffer.from('en.srt')
  const header = Buffer.alloc(30)
  header.write('PK\x03\x04')
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(0, 8)
  header.writeUInt32LE(payload.length, 18)
  header.writeUInt32LE(payload.length, 22)
  header.writeUInt16LE(name.length, 26)
  const zip = Buffer.concat([header, name, payload])
  assert.equal(unzipFirst(zip).toString('utf8'), text)
  const deflated = zlib.deflateRawSync(payload)
  header.writeUInt16LE(8, 8)
  header.writeUInt32LE(deflated.length, 18)
  const zipped = Buffer.concat([header, name, deflated])
  assert.equal(unzipFirst(zipped).toString('utf8'), text)
})
