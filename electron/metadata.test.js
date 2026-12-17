const assert = require('node:assert/strict')
const test = require('node:test')
const { lookupMovie, lookupShow, parseTitleYear } = require('./metadata')

test('strips resolution, codec, and release group', () => {
  const parsed = parseTitleYear('The.Matrix.1999.1080p.BluRay.x265-GROUP.mkv')
  assert.equal(parsed.title, 'The Matrix')
  assert.equal(parsed.year, 1999)
})

test('reads a parenthetical year and drops bracket tags', () => {
  const parsed = parseTitleYear('Dune (2021) [2160p] [HEVC].mkv')
  assert.equal(parsed.title, 'Dune')
  assert.equal(parsed.year, 2021)
})

test('keeps a title that has no year', () => {
  const parsed = parseTitleYear('Big Buck Bunny 1080p.mp4')
  assert.equal(parsed.title, 'Big Buck Bunny')
  assert.equal(parsed.year, null)
})

test('falls back to the raw filename when nothing is left', () => {
  const parsed = parseTitleYear('1080p.mkv')
  assert.equal(parsed.year, null)
  assert.equal(parsed.title.length > 0, true)
})

test('parses Freakier Friday from the scene name', () => {
  const parsed = parseTitleYear('Freakier Friday 2025 1080p WEB HEVC x265 BONE.mkv')
  assert.equal(parsed.title, 'Freakier Friday')
  assert.equal(parsed.year, 2025)
})

test('parses Friday 1995 and drops the directors-cut tag', () => {
  const parsed = parseTitleYear('Friday.1995.DC.1080p.BluRay.x264.AAC-ETRG')
  assert.equal(parsed.title, 'Friday')
  assert.equal(parsed.year, 1995)
})

test('parses The Thing 1982 and drops the remaster group', () => {
  const parsed = parseTitleYear('The.Thing.1982.REMASTERED.1080p.BluRay.6CH.ShAaNiG.mkv')
  assert.equal(parsed.title, 'The Thing')
  assert.equal(parsed.year, 1982)
})

test('parses Skinamarink from the parenthetical year', () => {
  const parsed = parseTitleYear('Skinamarink (2022) [1080p] [WEBRip] [YTS.MX]')
  assert.equal(parsed.title, 'Skinamarink')
  assert.equal(parsed.year, 2022)
})

test('keeps a leading year that belongs to the title', () => {
  const odyssey = parseTitleYear('2001.A.Space.Odyssey.1968.1080p.mkv')
  assert.equal(odyssey.title, '2001 A Space Odyssey')
  assert.equal(odyssey.year, 1968)
  const blade = parseTitleYear('Blade.Runner.2049.2017.2160p.mkv')
  assert.equal(blade.title, 'Blade Runner 2049')
  assert.equal(blade.year, 2017)
  const war = parseTitleYear('1917.2019.1080p.mkv')
  assert.equal(war.title, '1917')
  assert.equal(war.year, 2019)
})

test('parses a season pack down to the show title', () => {
  const parsed = parseTitleYear('Invincible.Season.1.S01.2021.1080p.WEB-DL.x265')
  assert.equal(parsed.title, 'Invincible')
  assert.equal(parsed.year, 2021)
})

test('strips scene tags and a trailing release group when there is no year', () => {
  const parsed = parseTitleYear('Some Movie 1080p x264-GRP.mkv')
  assert.equal(parsed.title, 'Some Movie')
  assert.equal(parsed.year, null)
  const tagged = parseTitleYear(
    'Movie.WEB.DC.REMASTERED.IMAX.CRITERION.UHD.BluRay.1080p.10bit.HDR10.HEVC.6CH.Directors.Cut.Extended.Cut.ShAaNiG.mkv',
  )
  assert.equal(tagged.title, 'Movie')
  assert.equal(tagged.year, null)
})

function jsonResponse(body, ok = true) {
  return {
    ok,
    json: async () => body,
  }
}

async function withFetch(mock, fn) {
  const original = globalThis.fetch
  globalThis.fetch = mock
  try {
    return await fn()
  } finally {
    globalThis.fetch = original
  }
}

test('lookupMovie returns the year-filtered hit', async () => {
  const calls = []
  const meta = await withFetch(async (input) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/search/movie')) {
      return jsonResponse({
        results: [
          {
            id: 11,
            title: 'Friday',
            release_date: '1995-04-26',
            poster_path: '/friday.jpg',
            overview: 'A day',
          },
        ],
      })
    }
    return jsonResponse({
      overview: 'A day in the neighborhood',
      genres: [{ name: 'Comedy' }],
      credits: { crew: [{ job: 'Director', name: 'F. Gary Gray' }] },
      runtime: 91,
    })
  }, () => lookupMovie('Friday', 1995, 'test-key'))
  const searches = calls.filter((url) => url.includes('/search/movie'))
  assert.equal(searches.length, 1)
  assert.match(searches[0], /[?&]year=1995(?:&|$)/)
  assert.equal(meta.title, 'Friday')
  assert.equal(meta.year, 1995)
  assert.equal(meta.tmdbId, 11)
  assert.equal(meta.posterUrl, 'https://image.tmdb.org/t/p/w780/friday.jpg')
  assert.equal(meta.director, 'F. Gary Gray')
  assert.equal(meta.runtimeMinutes, 91)
})

test('lookupMovie retries without a year and picks the closest release', async () => {
  const calls = []
  const meta = await withFetch(async (input) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/search/movie') && /[?&]year=/.test(url)) {
      return jsonResponse({ results: [] })
    }
    if (url.includes('/search/movie')) {
      return jsonResponse({
        results: [
          { id: 1, title: 'Far', release_date: '1990-01-01', poster_path: '/far.jpg' },
          { id: 2, title: 'Closer', release_date: '1994-06-01', poster_path: '/close.jpg' },
          { id: 3, title: 'Tie', release_date: '1996-06-01', poster_path: '/tie.jpg' },
        ],
      })
    }
    return jsonResponse({
      overview: 'Closest',
      genres: [{ name: 'Drama' }],
      credits: { crew: [] },
      runtime: 100,
    })
  }, () => lookupMovie('Friday', 1995, 'test-key'))
  const searches = calls.filter((url) => url.includes('/search/movie'))
  assert.equal(searches.length, 2)
  assert.match(searches[0], /[?&]year=1995(?:&|$)/)
  assert.equal(/[?&]year=/.test(searches[1]), false)
  assert.equal(meta.tmdbId, 2)
  assert.equal(meta.year, 1994)
  assert.equal(meta.title, 'Closer')
})

test('lookupMovie returns null when the network fails', async () => {
  const meta = await withFetch(async () => {
    throw new Error('offline')
  }, () => lookupMovie('Friday', 1995, 'test-key'))
  assert.equal(meta, null)
})

test('lookupShow searches TV, then loads the season episode titles', async () => {
  const calls = []
  const meta = await withFetch(async (input) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/search/tv') && /first_air_date_year=2021/.test(url)) {
      return jsonResponse({ results: [] })
    }
    if (url.includes('/search/tv')) {
      return jsonResponse({
        results: [
          {
            id: 95557,
            name: 'Invincible',
            first_air_date: '2021-03-25',
            poster_path: '/invincible.jpg',
            overview: 'A superhero',
          },
        ],
      })
    }
    if (url.includes('/season/1')) {
      return jsonResponse({
        episodes: [
          { episode_number: 1, name: "It's About Time", runtime: 48 },
          { episode_number: 2, name: 'Here Goes Nothing', runtime: 47 },
        ],
      })
    }
    return jsonResponse({
      overview: 'Mark Grayson',
      genres: [{ name: 'Animation' }],
      created_by: [{ name: 'Robert Kirkman' }],
      episode_run_time: [45],
    })
  }, () => lookupShow('Invincible', 2021, 1, 'test-key'))
  const searches = calls.filter((url) => url.includes('/search/tv'))
  assert.equal(searches.length, 2)
  assert.match(searches[0], /first_air_date_year=2021/)
  assert.equal(/first_air_date_year=/.test(searches[1]), false)
  assert.equal(meta.title, 'Invincible')
  assert.equal(meta.year, 2021)
  assert.equal(meta.tmdbId, 95557)
  assert.equal(meta.posterUrl, 'https://image.tmdb.org/t/p/w780/invincible.jpg')
  assert.equal(meta.director, 'Robert Kirkman')
  assert.equal(meta.kind, 'series')
  assert.deepEqual(meta.tags, ['animation'])
  assert.equal(meta.episodes[0].title, "It's About Time")
  assert.equal(meta.runtimeMinutes, 48)
})

test('lookupShow title-cases an all-caps show and its episodes', async () => {
  const meta = await withFetch(async (input) => {
    const url = String(input)
    if (url.includes('/search/tv')) {
      return jsonResponse({
        results: [
          {
            id: 9,
            name: 'INVINCIBLE',
            first_air_date: '2021-03-25',
            poster_path: '/i.jpg',
          },
        ],
      })
    }
    if (url.includes('/season/1')) {
      return jsonResponse({
        episodes: [{ episode_number: 1, name: "IT'S ABOUT TIME", runtime: 48 }],
      })
    }
    return jsonResponse({
      genres: [{ name: 'ANIMATION' }],
      created_by: [{ name: 'ROBERT KIRKMAN' }],
      episode_run_time: [45],
    })
  }, () => lookupShow('Invincible', 2021, 1, 'test-key'))
  assert.equal(meta.title, 'Invincible')
  assert.equal(meta.episodes[0].title, "It's About Time")
  assert.equal(meta.genre, 'Animation')
  assert.equal(meta.director, 'Robert Kirkman')
  assert.deepEqual(meta.tags, ['animation'])
})

test('lookupMovie skips fetch when the api key is missing', async () => {
  let calls = 0
  const meta = await withFetch(async () => {
    calls += 1
    throw new Error('should not fetch')
  }, async () => {
    const missing = await lookupMovie('Friday', 1995, '')
    const unset = await lookupMovie('Friday', 1995, undefined)
    return { missing, unset }
  })
  assert.equal(meta.missing, null)
  assert.equal(meta.unset, null)
  assert.equal(calls, 0)
})

test('real library names come out clean', () => {
  const cases = [
    ['www.Torrenting.com - It Follows 2015 1080p BluRay x264-nikt0', 'It Follows', 2015],
    ['www.Torrenting.com - John Wick 2014 PROPER 1080p UHD BluRay DD7 1 HDR x265-CtrlHD', 'John Wick', 2014],
    ['Batman.Caped.Crusader.S01.COMPLETE.1080p.AMZN.WEB.H264-SuccessfulCrab[TGx]', 'Batman Caped Crusader', null],
    ['Batman.Caped.Crusader.S02.1080p.WEBRip.10Bit.DDP5.1.x265-NeoNoir', 'Batman Caped Crusader', null],
    ['Harley.Quinn.S01.COMPLETE.720p.DCU.WEBRip.x264-GalaxyTV[TGx]', 'Harley Quinn', null],
    ['Invincible - Season 2', 'Invincible', null],
    ['Ted - Season 1 (2024)', 'Ted', 2024],
    ['John Wick Chapter 1-4 2014-2023 1080p BluRay HEVC x265 5.1 BONE', 'John Wick Chapter 1-4', 2014],
    ['Ted.2.2015.EXTENDED.1080p.BluRay.x265-RBG.mp4', 'Ted 2', 2015],
  ]
  for (const [name, title, year] of cases) {
    const parsed = parseTitleYear(name)
    assert.equal(parsed.title, title, name)
    assert.equal(parsed.year, year, name)
  }
})

test('a release named only by its season has no title of its own', () => {
  assert.equal(parseTitleYear('Season 1').title, '')
})
