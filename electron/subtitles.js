const fs = require('fs')
const os = require('os')
const path = require('path')

const TEXT_SUB_EXTENSIONS = new Set(['.srt', '.vtt', '.ass', '.ssa'])
const TEXT_SUB_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'text', 'mov_text', 'webvtt'])

const ENGLISH_WORDS = new Set(['en', 'eng', 'english'])
const FOREIGN_WORDS = new Set([
  'fre',
  'fra',
  'fr',
  'french',
  'ger',
  'deu',
  'de',
  'german',
  'spa',
  'es',
  'spanish',
  'ita',
  'italian',
  'rus',
  'ru',
  'russian',
  'jpn',
  'ja',
  'japanese',
  'kor',
  'ko',
  'korean',
  'chi',
  'zho',
  'zh',
  'chinese',
  'por',
  'pt',
  'portuguese',
  'pol',
  'pl',
  'polish',
  'dut',
  'nld',
  'nl',
  'dutch',
  'swe',
  'sv',
  'swedish',
  'nor',
  'norwegian',
  'dan',
  'da',
  'danish',
  'fin',
  'fi',
  'finnish',
  'ara',
  'ar',
  'arabic',
  'hin',
  'hi',
  'hindi',
  'tur',
  'tr',
  'turkish',
  'ukr',
  'uk',
  'ukrainian',
  'heb',
  'he',
  'hebrew',
  'tha',
  'th',
  'thai',
  'vie',
  'vi',
  'vietnamese',
  'hun',
  'hu',
  'hungarian',
  'cze',
  'cs',
  'czech',
  'rum',
  'ro',
  'romanian',
  'gre',
  'el',
  'greek',
])

function nameTokens(name) {
  return String(name || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function basename(name) {
  return String(name || '').split(/[/\\]/).pop() || String(name || '')
}

function extensionOf(name) {
  const base = basename(name)
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot).toLowerCase()
}

function folderOf(name) {
  const parts = String(name || '').split(/[/\\]/)
  parts.pop()
  return parts.join('/').toLowerCase()
}

function episodeKey(name) {
  const match = String(name || '').match(/S(\d{1,2})[\s._-]*E(\d{1,3})/i)
  if (!match) return ''
  return `${Number(match[1])}:${Number(match[2])}`
}

function languageScore(name) {
  const parts = nameTokens(name)
  const english = parts.some((part) => ENGLISH_WORDS.has(part))
  const foreign = parts.some((part) => FOREIGN_WORDS.has(part))
  if (english) return parts.includes('forced') ? 4 : 10
  if (foreign) return -1
  return parts.includes('forced') ? -5 : 1
}

function fileName(file) {
  return file?.path || file?.name || ''
}

function pickEnglishSidecar(files, videoFile) {
  const videoPath = fileName(videoFile)
  const key = episodeKey(videoPath)
  const dir = folderOf(videoPath)
  let best = null
  let bestScore = -1
  for (const file of files || []) {
    if (file === videoFile) continue
    const name = fileName(file)
    if (!TEXT_SUB_EXTENSIONS.has(extensionOf(name))) continue
    const otherKey = episodeKey(name)
    if (key && otherKey !== key) continue
    let score = languageScore(name)
    if (score < 0) continue
    if (key && otherKey === key) score += 5
    if (folderOf(name) === dir) score += 2
    if (score > bestScore) {
      best = file
      bestScore = score
    }
  }
  return best
}

function pickEnglishEmbedded(tracks) {
  let best = null
  let bestScore = -1
  for (const track of tracks || []) {
    const codec = String(track?.codec || '').toLowerCase()
    if (!TEXT_SUB_CODECS.has(codec)) continue
    const label = `${track.language || ''} ${track.title || ''}`
    const score = languageScore(label)
    if (score < 0) continue
    if (score > bestScore) {
      best = track
      bestScore = score
    }
  }
  return best
}

function decodeSubtitle(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '')
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString('utf8')
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString('utf16le')
  }
  const utf8 = bytes.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  return bytes.toString('latin1')
}

function cleanCueText(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\{[^}]+\}/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()
}

function srtToVtt(text) {
  const cleaned = String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
  const body = cleaned.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
  return `WEBVTT\n\n${body}\n`
}

function ensureVtt(text) {
  const cleaned = String(text || '').replace(/^\uFEFF/, '').trim()
  if (/^WEBVTT\b/.test(cleaned)) return `${cleaned}\n`
  return srtToVtt(cleaned)
}

function timestampToSeconds(value) {
  const text = String(value || '').trim().split(/\s+/)[0]
  const full = text.match(/^(\d+):(\d{2}):(\d{2})\.(\d{3})$/)
  if (full) {
    return Number(full[1]) * 3600 + Number(full[2]) * 60 + Number(full[3]) + Number(full[4]) / 1000
  }
  const short = text.match(/^(\d+):(\d{2})\.(\d{3})$/)
  if (short) return Number(short[1]) * 60 + Number(short[2]) + Number(short[3]) / 1000
  return null
}

function parseVtt(input) {
  const lines = String(input || '').replace(/\r/g, '').split('\n')
  const cues = []
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].includes('-->')) continue
    const [rawStart, rawEnd] = lines[index].split('-->')
    const start = timestampToSeconds(rawStart)
    const end = timestampToSeconds(rawEnd)
    if (start == null || end == null || end <= start) continue
    const text = []
    index += 1
    while (index < lines.length && lines[index].trim()) {
      text.push(lines[index])
      index += 1
    }
    const cue = cleanCueText(text.join('\n'))
    if (cue) cues.push({ start, end, text: cue })
  }
  return cues
}

function textToVtt(buffer, filename) {
  const ext = extensionOf(filename)
  const text = decodeSubtitle(buffer)
  if (ext === '.vtt') return ensureVtt(text)
  if (ext === '.srt') return srtToVtt(text)
  return ''
}

function readWholeFile(file) {
  if (typeof file.select === 'function') {
    try {
      file.select()
    } catch {
      // Already selected.
    }
  }
  return new Promise((resolve, reject) => {
    let stream
    try {
      stream = file.createReadStream()
    } catch (error) {
      reject(error)
      return
    }
    const chunks = []
    const timer = setTimeout(() => {
      stream.destroy()
      reject(new Error('Timed out waiting for the subtitle file.'))
    }, 20000)
    const fail = (error) => {
      clearTimeout(timer)
      reject(error)
    }
    stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    stream.on('end', () => {
      clearTimeout(timer)
      resolve(Buffer.concat(chunks))
    })
    stream.on('error', fail)
  })
}

function ffmpegToVtt(configure) {
  const { getFfmpeg } = require('./transcodeServer')
  const command = configure(getFfmpeg())
  return new Promise((resolve, reject) => {
    const chunks = []
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      try {
        command.kill('SIGKILL')
      } catch {
        // The process already exited.
      }
      finish(new Error('Timed out extracting subtitles.'))
    }, 25000)
    let stream
    try {
      stream = command.pipe()
    } catch (error) {
      finish(error)
      return
    }
    stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    stream.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')))
    stream.on('error', (error) => finish(error))
    command.on('error', (error) => finish(error))
  })
}

async function assBufferToVtt(buffer) {
  const tmp = path.join(os.tmpdir(), `lumen-sub-${Date.now()}-${Math.random().toString(16).slice(2)}.ass`)
  await fs.promises.writeFile(tmp, buffer)
  try {
    return await ffmpegToVtt((ffmpeg) => ffmpeg(tmp).format('webvtt'))
  } finally {
    fs.promises.rm(tmp, { force: true }).catch(() => {})
  }
}

function embeddedToVtt(inputUrl, streamIndex) {
  return ffmpegToVtt((ffmpeg) =>
    ffmpeg(inputUrl)
      .inputOptions(['-analyzeduration', '10000000', '-probesize', '10000000'])
      .outputOptions(['-map', `0:${Number(streamIndex)}`])
      .format('webvtt'),
  )
}

async function loadEnglishSubtitle({ files, videoFile, embeddedTracks, inputUrl }) {
  const sidecar = pickEnglishSidecar(files, videoFile)
  if (sidecar) {
    const name = fileName(sidecar)
    const buffer = await readWholeFile(sidecar)
    const ext = extensionOf(name)
    const vtt =
      ext === '.ass' || ext === '.ssa' ? await assBufferToVtt(buffer) : textToVtt(buffer, name)
    return vtt && String(vtt).includes('WEBVTT') ? vtt : ''
  }
  const track = pickEnglishEmbedded(embeddedTracks)
  if (!track || !inputUrl || !Number.isInteger(Number(track.index))) return ''
  const vtt = await embeddedToVtt(inputUrl, track.index)
  return vtt && String(vtt).includes('WEBVTT') ? vtt : ''
}

module.exports = {
  TEXT_SUB_CODECS,
  decodeSubtitle,
  loadEnglishSubtitle,
  parseVtt,
  pickEnglishEmbedded,
  pickEnglishSidecar,
  srtToVtt,
  textToVtt,
}
