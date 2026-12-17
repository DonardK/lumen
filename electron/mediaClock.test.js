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
