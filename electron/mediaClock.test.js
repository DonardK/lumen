const assert = require('node:assert/strict')
const test = require('node:test')
const { firstProgressSeconds, mediaStartFromProgress } = require('./mediaClock')

test('the first negative ffmpeg clock is the keyframe before the requested time', () => {
  const line = 'size=0kB time=-00:00:02.08 bitrate=N/A speed=N/A'
  assert.equal(firstProgressSeconds(line), -2.08)
  assert.ok(Math.abs(mediaStartFromProgress(12, -2.08) - 9.92) < 0.001)
})

test('a non-negative first clock keeps the requested time', () => {
  assert.equal(firstProgressSeconds('time=00:00:00.96 bitrate=1'), 0.96)
  assert.equal(mediaStartFromProgress(12, 0.96), 12)
  assert.equal(firstProgressSeconds('no clock here'), null)
})

test('the desktop stream keeps movie time after a seek, so subtitles need no offset', () => {
  const { execFileSync } = require('child_process')
  const fs = require('fs')
  const os = require('os')
  const path = require('path')
  const { DESKTOP_MP4_OPTIONS } = require('./transcodeServer')
  const ffmpeg = require('ffmpeg-static')
  const ffprobe = require('ffprobe-static').path
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-clock-'))
  const source = path.join(dir, 'src.mkv')
  const output = path.join(dir, 'out.mp4')
  try {
    // Keyframes every 5 s: a copied seek to 23 s really starts at 20 s.
    execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=25',
      '-t', '30', '-c:v', 'libx264', '-g', '125', '-keyint_min', '125', '-sc_threshold', '0', source])
    execFileSync(ffmpeg, ['-loglevel', 'error', '-ss', '23', '-noaccurate_seek', '-i', source,
      ...DESKTOP_MP4_OPTIONS, '-map', '0:v:0', '-c:v', 'copy', '-f', 'mp4', output])
    const start = Number(execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=start_time',
      '-of', 'csv=p=0', output]).toString())
    assert.ok(Math.abs(start - 20) < 0.2, `stream starts at ${start}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
