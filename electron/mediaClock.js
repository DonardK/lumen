function ffmpegClockSeconds(token) {
  const text = String(token || '').trim()
  const negative = text.startsWith('-')
  const body = negative ? text.slice(1) : text
  const parts = body.split(':').map(Number)
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return null
  const seconds = parts[0] * 3600 + parts[1] * 60 + parts[2]
  return negative ? -seconds : seconds
}

function firstProgressSeconds(line) {
  const match = /time=(-?\d+:\d+:\d+(?:\.\d+)?)/.exec(String(line || ''))
  if (!match) return null
  return ffmpegClockSeconds(match[1])
}

function mediaStartFromProgress(requested, firstTime) {
  const seek = Math.max(0, Number(requested) || 0)
  if (!Number.isFinite(firstTime)) return seek
  // A copied stream starts on the previous keyframe. ffmpeg reports that
  // gap as a negative time before it shifts the output clock to zero.
  if (firstTime < -0.05 && firstTime > -30) return Math.max(0, seek + firstTime)
  return seek
}

module.exports = {
  ffmpegClockSeconds,
  firstProgressSeconds,
  mediaStartFromProgress,
}
