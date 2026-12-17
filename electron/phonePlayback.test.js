const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const test = require('node:test')
const { rewritePhonePlaylist, rewritePlaylist, toPhoneStreamUrl } = require('./remoteServer')
const { TranscodeServer, parseHlsPath, portablePlaylist } = require('./transcodeServer')

const HASH = 'a'.repeat(40)

test('parseHlsPath accepts a playlist and a segment, and rejects traversal', () => {
  assert.deepEqual(parseHlsPath(`/hls/${HASH}/2/index.m3u8`), {
    infoHash: HASH,
    fileIndex: 2,
    name: 'index.m3u8',
  })
  assert.equal(parseHlsPath(`/hls/${HASH}/2/seg00012.ts`).name, 'seg00012.ts')
  assert.equal(parseHlsPath(`/hls/${HASH}/2/../secret.ts`), null)
  assert.equal(parseHlsPath('/stream'), null)
})

test('portablePlaylist keeps only file names', () => {
  const text = [
    '#EXTM3U',
    '#EXTINF:4.0,',
    'C:\\tmp\\lumen\\seg00000.ts',
    '#EXT-X-MAP:URI="C:\\tmp\\lumen\\init.mp4"',
  ].join('\n')
  const next = portablePlaylist(text)
  assert.match(next, /^#EXTM3U/m)
  assert.match(next, /^seg00000\.ts$/m)
  assert.match(next, /URI="init\.mp4"/)
  assert.doesNotMatch(next, /tmp/)
})

test('toPhoneStreamUrl turns a transcode into an HLS playlist and leaves direct play as a file', () => {
  const host = '192.168.1.3:4780'
  const direct = toPhoneStreamUrl(
    { ok: true, mode: 'direct', streamUrl: 'http://127.0.0.1:9/0' },
    host,
    'token',
  )
  assert.equal(
    direct,
    'http://192.168.1.3:4780/media?k=token&src=' + encodeURIComponent('http://127.0.0.1:9/0'),
  )
  const converted = toPhoneStreamUrl(
    {
      ok: true,
      mode: 'transcode',
      streamUrl: `http://127.0.0.1:9/stream?infoHash=${HASH}&file=3&t=12`,
    },
    host,
    'token',
  )
  const parsed = new URL(converted)
  assert.equal(parsed.pathname, `/hls/${HASH}/3/index.m3u8`)
  assert.equal(parsed.searchParams.get('t'), '12')
  assert.equal(parsed.searchParams.get('port'), '9')
  assert.equal(parsed.searchParams.get('k'), 'token')
})

function isHlsPlaybackUrl(streamUrl) {
  const source = fs
    .readFileSync(path.join(__dirname, '../src/lib/playbackUrl.ts'), 'utf8')
    .replace('export function', 'function')
    .replace('(streamUrl: string)', '(streamUrl)')
  const load = new Function(`${source}\nreturn isHlsPlaybackUrl`)
  return load()(streamUrl)
}

test('a phone playlist address ends in index.m3u8 so the phone will play it', () => {
  const converted = toPhoneStreamUrl(
    {
      ok: true,
      mode: 'transcode',
      streamUrl: `http://127.0.0.1:9/stream?infoHash=${HASH}&file=3&t=0`,
    },
    '192.168.1.3:4780',
    'token',
  )
  assert.match(converted, /\/index\.m3u8\?/)
  assert.equal(isHlsPlaybackUrl(converted), true)
  const direct = toPhoneStreamUrl(
    { ok: true, mode: 'direct', streamUrl: 'http://127.0.0.1:9/0' },
    '192.168.1.3:4780',
    'token',
  )
  assert.equal(isHlsPlaybackUrl(direct), false)
})

test('phone playlist segments keep a .ts address and the session token', () => {
  const body = ['#EXTM3U', '#EXTINF:4.0,', 'seg00000.ts'].join('\n')
  const text = rewritePhonePlaylist(body, {
    host: '192.168.1.3:4780',
    token: 'token',
    port: 9,
    infoHash: HASH,
    file: '0',
  })
  const segment = text.split('\n').find((line) => line.includes('seg00000.ts'))
  const url = new URL(segment)
  assert.equal(url.pathname, `/hls/${HASH}/0/seg00000.ts`)
  assert.equal(url.searchParams.get('k'), 'token')
  assert.equal(url.searchParams.get('port'), '9')
})

test('rewritePlaylist points local segments back through the phone', () => {
  const playlistUrl = `http://127.0.0.1:9/hls/${HASH}/0/index.m3u8?t=0`
  const body = ['#EXTM3U', '#EXTINF:4.0,', 'seg00000.ts', '#EXT-X-MAP:URI="init.mp4"'].join('\n')
  const text = rewritePlaylist(body, playlistUrl, (local) => `wrapped:${local}`)
  assert.match(
    text,
    new RegExp(`wrapped:http://127\\.0\\.0\\.1:9/hls/${HASH}/0/seg00000\\.ts`),
  )
  assert.match(text, /URI="wrapped:http:\/\/127\.0\.0\.1:9\/hls\//)
})

function run(binary, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(stderr)
      else reject(new Error(stderr || `ffmpeg exited ${code}`))
    })
  })
}

test('phone HLS playlist serves a segment the browser can request', { timeout: 60_000 }, async () => {
  const ffmpeg = require('ffmpeg-static')
  if (!ffmpeg || !fs.existsSync(ffmpeg)) {
    return
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-hls-test-'))
  const sample = path.join(dir, 'sample.mp4')
  const server = new TranscodeServer()
  try {
    await run(ffmpeg, [
      '-hide_banner',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=160x90:rate=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      sample,
    ])
    const port = await server.ensure()
    server.register(HASH, 1, {
      probe: {
        copyVideo: true,
        copyAudio: true,
        audioCodec: 'aac',
        height: 90,
      },
      inputUrl: sample,
    })
    const playlist = await new Promise((resolve, reject) => {
      const request = http.get(
        `http://127.0.0.1:${port}/hls/${HASH}/1/index.m3u8?t=0`,
        (response) => {
          const chunks = []
          response.on('data', (chunk) => chunks.push(chunk))
          response.on('end', () => {
            resolve({
              status: response.statusCode,
              type: response.headers['content-type'],
              body: Buffer.concat(chunks).toString('utf8'),
            })
          })
        },
      )
      request.on('error', reject)
    })
    assert.equal(playlist.status, 200)
    assert.match(playlist.type, /mpegurl/)
    assert.match(playlist.body, /#EXTINF/)
    const segment = playlist.body.split(/\r?\n/).find((line) => line.endsWith('.ts'))
    assert.ok(segment)
    const file = await new Promise((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}/hls/${HASH}/1/${segment}`, (response) => {
          const chunks = []
          response.on('data', (chunk) => chunks.push(chunk))
          response.on('end', () => {
            resolve({ status: response.statusCode, size: Buffer.concat(chunks).length })
          })
        })
        .on('error', reject)
    })
    assert.equal(file.status, 200)
    assert.ok(file.size > 100)
  } finally {
    server.killAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
