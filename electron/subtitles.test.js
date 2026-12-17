const assert = require('node:assert/strict')
const test = require('node:test')
const {
  parseVtt,
  pickEnglishEmbedded,
  pickEnglishSidecar,
  srtToVtt,
} = require('./subtitles')

function file(path) {
  return { path, name: path }
}

test('picks the English sidecar that matches the episode', () => {
  const video = file('Show/Show.S01E01.mkv')
  const chosen = pickEnglishSidecar(
    [
      video,
      file('Show/Show.S01E01.fre.srt'),
      file('Show/Show.S01E02.en.srt'),
      file('Show/Show.S01E01.en.srt'),
    ],
    video,
  )
  assert.equal(chosen.path, 'Show/Show.S01E01.en.srt')
})

test('uses an unlabeled subtitle and prefers it over a forced English track', () => {
  const video = file('Movie/Movie.mkv')
  const unlabeled = pickEnglishSidecar([video, file('Movie/Movie.srt')], video)
  assert.equal(unlabeled.path, 'Movie/Movie.srt')
  const preferred = pickEnglishSidecar(
    [video, file('Movie/Movie.forced.eng.srt'), file('Movie/Movie.eng.srt')],
    video,
  )
  assert.equal(preferred.path, 'Movie/Movie.eng.srt')
})

test('does not reuse a season subtitle that is not this episode', () => {
  const video = file('Show/Show.S01E02.mkv')
  assert.equal(
    pickEnglishSidecar([video, file('Show/Show.en.srt'), file('Show/Show.S01E01.en.srt')], video),
    null,
  )
  const exact = pickEnglishSidecar(
    [video, file('Show/Show.en.srt'), file('Show/Show.S01E02.en.srt')],
    video,
  )
  assert.equal(exact.path, 'Show/Show.S01E02.en.srt')
})

test('ignores a sidecar from a different episode and a foreign-only set', () => {
  const video = file('Show/Show.S01E03.mkv')
  assert.equal(
    pickEnglishSidecar([video, file('Show/Show.S01E01.en.srt')], video),
    null,
  )
  assert.equal(
    pickEnglishSidecar([video, file('Show/Show.S01E03.fre.srt')], video),
    null,
  )
})

test('picks an English text track and skips bitmap subtitles', () => {
  const chosen = pickEnglishEmbedded([
    { index: 3, codec: 'hdmv_pgs_subtitle', language: 'eng', title: 'English' },
    { index: 4, codec: 'subrip', language: 'fre', title: 'French' },
    { index: 5, codec: 'ass', language: 'eng', title: 'English' },
  ])
  assert.equal(chosen.index, 5)
  assert.equal(
    pickEnglishEmbedded([{ index: 1, codec: 'subrip', language: 'spa', title: 'Spanish' }]),
    null,
  )
})

test('converts srt timestamps and reads a cue at the movie clock', () => {
  const vtt = srtToVtt('1\n00:00:10,000 --> 00:00:12,500\nHello\nthere\n')
  assert.match(vtt, /^WEBVTT/)
  assert.match(vtt, /00:00:10\.000 --> 00:00:12\.500/)
  const cues = parseVtt(vtt)
  assert.equal(cues.length, 1)
  assert.equal(cues[0].start, 10)
  assert.equal(cues[0].end, 12.5)
  assert.equal(cues[0].text, 'Hello\nthere')
  assert.equal(cues.find((cue) => 11 >= cue.start && 11 < cue.end)?.text, 'Hello\nthere')
})

test('strips subtitle styling tags', () => {
  const cues = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<i>Hello</i> {\\an8}\n')
  assert.equal(cues[0].text, 'Hello')
})
