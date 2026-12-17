const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { PassThrough } = require('stream')
const { firstProgressSeconds, mediaStartFromProgress } = require('./mediaClock')

const SAMPLE_BYTES = 8 * 1024 * 1024

function appError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function binaryPath(packageName) {
  let raw
  try {
    raw = require(packageName)
  } catch {
    return ''
  }
  const candidate = typeof raw === 'string' ? raw : raw && raw.path
  if (typeof candidate !== 'string' || !candidate) return ''
  const unpacked = candidate.includes('app.asar')
    ? candidate.replace('app.asar', 'app.asar.unpacked')
    : candidate
  if (fs.existsSync(unpacked)) return unpacked
  if (fs.existsSync(candidate)) return candidate
  return ''
}

let ffmpeg = null

function getFfmpeg() {
  if (ffmpeg) return ffmpeg
  ffmpeg = require('fluent-ffmpeg')
  const ffmpegBin = binaryPath('ffmpeg-static')
  const ffprobeBin = binaryPath('ffprobe-static')
  if (!ffmpegBin) {
    throw appError(
      'ffmpeg',
      'Could not optimize this file for playback. ffmpeg was not found.',
    )
  }
  ffmpeg.setFfmpegPath(ffmpegBin)
  if (ffprobeBin) ffmpeg.setFfprobePath(ffprobeBin)
  return ffmpeg
}

function asNodeStream(fileStream) {
  const pass = new PassThrough()
  const resume = () => {
    if (typeof fileStream.resume === 'function') fileStream.resume()
  }
  fileStream.on('data', (chunk) => {
    if (!pass.write(chunk)) {
      if (typeof fileStream.pause === 'function') fileStream.pause()
    }
  })
  fileStream.on('end', () => pass.end())
  fileStream.on('error', (error) => pass.destroy(error))
  pass.on('drain', resume)
  const closeSource = () => {
    if (typeof fileStream.destroy === 'function') fileStream.destroy()
  }
  pass.on('close', closeSource)
  resume()
  return pass
}

function readSample(file, torrent) {
  const end = Math.min(file.length - 1, SAMPLE_BYTES - 1)
  if (end < 0) {
    return Promise.reject(
      appError('no-playable-file', 'This torrent does not contain a playable video file.'),
    )
  }

  const tmp = path.join(
    os.tmpdir(),
    `lumen-probe-${torrent.infoHash}-${Date.now()}.bin`,
  )
  const output = fs.createWriteStream(tmp)
  const input = asNodeStream(file.createReadStream({ start: 0, end }))

  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(peerTimer)
      clearTimeout(maxTimer)
      if (error) {
        input.destroy()
        output.destroy()
        fs.rm(tmp, { force: true }, () => {})
        reject(error)
        return
      }
      resolve(value)
    }

    const peerTimer = setTimeout(() => {
      if (torrent.numPeers === 0 && file.downloaded === 0 && !torrent.done) {
        finish(
          appError(
            'no-peers',
            'No peers found after 20 seconds. This torrent may be dead, or the network is blocking DHT.',
          ),
        )
      }
    }, 20000)

    const maxTimer = setTimeout(() => {
      finish(
        appError(
          'no-peers',
          'No peers found after 20 seconds. This torrent may be dead, or the network is blocking DHT.',
        ),
      )
    }, 45000)

    input.on('error', (error) => finish(error))
    output.on('error', (error) => finish(error))
    output.on('finish', () => finish(null, tmp))
    input.pipe(output)
  })
}

function classify(data, filename) {
  const formatName = String(data?.format?.format_name || '').toLowerCase()
  const streams = Array.isArray(data?.streams) ? data.streams : []
  const video = streams.find((stream) => stream.codec_type === 'video')
  const audio = streams.find((stream) => stream.codec_type === 'audio')
  const videoCodec = String(video?.codec_name || '').toLowerCase()
  const audioCodec = String(audio?.codec_name || '').toLowerCase()
  const ext = path.extname(filename).toLowerCase()
  const duration = Number(data?.format?.duration)
  const isWebm = ext === '.webm' && formatName.includes('webm')
  const isMp4 =
    (ext === '.mp4' || ext === '.m4v') &&
    (formatName.includes('mp4') || formatName.includes('mov'))
  const videoOk =
    (isWebm && (videoCodec === 'vp8' || videoCodec === 'vp9')) ||
    (isMp4 && videoCodec === 'h264')
  const audioOk =
    !audio ||
    (isWebm && (audioCodec === 'opus' || audioCodec === 'vorbis')) ||
    (isMp4 && audioCodec === 'aac')
  const copyVideo = videoCodec === 'h264'
  const copyAudio = !audio || audioCodec === 'aac'
  const subtitles = streams
    .filter((stream) => stream.codec_type === 'subtitle')
    .map((stream) => ({
      index: stream.index,
      codec: String(stream.codec_name || '').toLowerCase(),
      language: stream.tags?.language || stream.tags?.lang || '',
      title: stream.tags?.title || '',
    }))

  let delivery = 'transcode'
  if (videoOk && audioOk) delivery = 'direct'
  else if (copyVideo) delivery = 'remux'

  return {
    mode: delivery === 'direct' ? 'direct' : 'transcode',
    delivery,
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    videoCodec,
    audioCodec,
    height: Number(video?.height) || 0,
    copyVideo,
    copyAudio,
    subtitles,
  }
}

function probeWithFfprobe(samplePath) {
  const command = getFfmpeg()
  return new Promise((resolve, reject) => {
    command.ffprobe(samplePath, (error, data) => {
      if (error) reject(error)
      else resolve(data)
    })
  })
}

async function probeFile(file, torrent) {
  const sample = await readSample(file, torrent)
  try {
    const data = await probeWithFfprobe(sample)
    return classify(data, file.name || file.path || '')
  } catch (error) {
    console.error('[probe] ffprobe failed, using transcode', error)
    return {
      mode: 'transcode',
      delivery: 'transcode',
      duration: null,
      videoCodec: '',
      audioCodec: '',
      height: 0,
      copyVideo: false,
      copyAudio: false,
      subtitles: [],
    }
  } finally {
    fs.rm(sample, { force: true }, () => {})
  }
}

function isLocalAddress(address) {
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  )
}

function watchMediaStart(command, seek, infoHash, fileIndex, emit) {
  if (typeof emit !== 'function') return
  let done = false
  let lowest = null
  let seen = 0
  const finish = () => {
    if (done || lowest == null) return
    done = true
    emit(infoHash, Number(fileIndex), mediaStartFromProgress(seek, lowest), seek)
  }
  command.on('stderr', (line) => {
    if (done) return
    const clock = firstProgressSeconds(line)
    if (clock == null) return
    seen += 1
    if (lowest == null || clock < lowest) lowest = clock
    // The keyframe gap shows up as a negative time. A later positive time
    // means playback has started and the gap will not get any larger.
    if (clock < -0.05 || clock > 0.2 || seen >= 6) finish()
  })
}

// Keep the movie's own timestamps after a seek (as Jellyfin does). With
// frag_discont the browser then reports currentTime as real movie time,
// so subtitles never depend on guessing where the keyframe landed.
const DESKTOP_MP4_OPTIONS = [
  '-copyts',
  '-start_at_zero',
  '-movflags',
  'frag_keyframe+empty_moov+default_base_moof+frag_discont',
  '-frag_duration',
  '500000',
  '-max_muxing_queue_size',
  '1024',
  '-avoid_negative_ts',
  'make_non_negative',
]

function ignoredFfmpegError(error) {
  const message = String(error?.message || error || '')
  return /killed|sigkill|sigint|output stream closed|premature close|ffmpeg was killed/i.test(
    message,
  )
}

const HLS_ROOT = path.join(os.tmpdir(), 'lumen-hls')

function parseHlsPath(pathname) {
  const match = /^\/hls\/([a-f0-9]{40})\/(\d+)\/(index\.m3u8|seg\d+\.ts)$/i.exec(pathname || '')
  if (!match) return null
  return {
    infoHash: match[1].toLowerCase(),
    fileIndex: Number(match[2]),
    name: match[3].toLowerCase() === 'index.m3u8' ? 'index.m3u8' : match[3],
  }
}

function portablePlaylist(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => {
      if (!line || line.startsWith('#')) {
        return line.replace(/URI="([^"]*)"/g, (_full, uri) => {
          const name = path.basename(String(uri).replaceAll('\\', '/'))
          return `URI="${name}"`
        })
      }
      const trimmed = line.trim()
      if (!trimmed) return line
      return path.basename(trimmed.replaceAll('\\', '/'))
    })
    .join('\n')
}

function hlsDirectory(infoHash, fileIndex) {
  return path.join(HLS_ROOT, infoHash, String(fileIndex))
}

function removeHlsDirectory(infoHash, fileIndex) {
  fs.rm(hlsDirectory(infoHash, fileIndex), { recursive: true, force: true }, () => {})
}

class TranscodeServer {
  constructor({ onError, onMediaStart } = {}) {
    this.onError = onError || (() => {})
    this.onMediaStart = onMediaStart || (() => {})
    this.server = null
    this.port = 0
    this.starting = null
    this.jobs = new Map()
    this.commands = new Map()
    this.hlsJobs = new Map()
  }

  ensure() {
    if (this.port) return Promise.resolve(this.port)
    if (this.starting) return this.starting
    this.starting = new Promise((resolve, reject) => {
      this.server = http.createServer((request, response) => {
        this._handle(request, response)
      })
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => {
        this.server.removeListener('error', reject)
        // Keep a listener attached so a late socket error can never crash the app.
        this.server.on('error', (error) => console.error('[transcode]', error))
        const address = this.server.address()
        this.port = address.port
        resolve(this.port)
      })
    })
    return this.starting
  }

  register(infoHash, fileIndex, job) {
    this.jobs.set(`${infoHash}:${fileIndex}`, job)
  }

  unregister(infoHash) {
    for (const key of [...this.jobs.keys()]) {
      if (key.startsWith(`${infoHash}:`)) {
        this._stop(key)
        this.jobs.delete(key)
      }
    }
    fs.rm(path.join(HLS_ROOT, String(infoHash || '').toLowerCase()), {
      recursive: true,
      force: true,
    }, () => {})
  }

  streamUrl(infoHash, fileIndex) {
    const params = new URLSearchParams({
      infoHash,
      file: String(fileIndex),
      t: '0',
    })
    return `http://127.0.0.1:${this.port}/stream?${params.toString()}`
  }

  killAll() {
    for (const key of [...this.commands.keys()]) this._stop(key)
    fs.rm(HLS_ROOT, { recursive: true, force: true }, () => {})
    if (this.server) {
      this.server.close()
      this.server = null
      this.port = 0
      this.starting = null
    }
  }

  _stop(key) {
    const entry = this.hlsJobs.get(key)
    this.hlsJobs.delete(key)
    if (entry?.timer) clearInterval(entry.timer)
    if (entry && !entry.settled) {
      entry.settled = true
      entry.failed = true
      const replaced = appError('unknown', 'Playback was replaced.')
      replaced.replaced = true
      entry.reject?.(replaced)
    }
    const command = this.commands.get(key)
    if (!command) return
    this.commands.delete(key)
    try {
      command.kill('SIGKILL')
    } catch {
      // The process already exited.
    }
  }

  _handle(request, response) {
    if (!isLocalAddress(request.socket.remoteAddress)) {
      response.writeHead(403)
      response.end()
      return
    }

    let url
    try {
      url = new URL(request.url || '/', 'http://127.0.0.1')
    } catch {
      response.writeHead(400)
      response.end()
      return
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range',
      })
      response.end()
      return
    }

    const hls = parseHlsPath(url.pathname)
    if (hls) {
      void this._serveHls(request, response, url, hls)
      return
    }

    if (url.pathname !== '/stream') {
      response.writeHead(404)
      response.end()
      return
    }

    const infoHash = url.searchParams.get('infoHash') || ''
    const fileIndex = Number(url.searchParams.get('file'))
    const seek = Math.max(0, Number(url.searchParams.get('t')) || 0)
    const job = this.jobs.get(`${infoHash}:${fileIndex}`)
    if (!job) {
      response.writeHead(404)
      response.end()
      return
    }

    if (request.method === 'HEAD') {
      response.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      })
      response.end()
      return
    }

    if (request.method !== 'GET') {
      response.writeHead(405)
      response.end()
      return
    }

    const key = `${infoHash}:${fileIndex}`
    this._stop(key)
    if (typeof job.prepareSeek === 'function') {
      try {
        job.prepareSeek(seek)
      } catch (error) {
        console.error('[transcode] seek priority failed', error)
      }
    }

    let command
    try {
      command = this._spawn(job, seek, response, infoHash, fileIndex)
    } catch (error) {
      this.onError(infoHash, error.message)
      if (!response.headersSent) {
        response.writeHead(500)
        response.end(error.message)
      }
      return
    }

    this.commands.set(key, command)
    const clear = () => {
      if (this.commands.get(key) === command) this.commands.delete(key)
    }
    // The previous request closes after a seek. Only stop this command,
    // otherwise that close kills the ffmpeg process that just replaced it
    // and the player waits forever.
    request.on('close', () => {
      if (this.commands.get(key) === command) this._stop(key)
      clear()
    })
    command.on('end', clear)
  }

  async _serveHls(request, response, url, hls) {
    const key = `${hls.infoHash}:${hls.fileIndex}`
    if (!this.jobs.has(key)) {
      response.writeHead(404)
      response.end()
      return
    }
    const seek = Math.max(0, Number(url.searchParams.get('t')) || 0)
    const dir = hlsDirectory(hls.infoHash, hls.fileIndex)
    try {
      if (hls.name === 'index.m3u8') {
        await this._ensureHls(hls.infoHash, hls.fileIndex, seek)
        const playlistPath = path.join(dir, 'index.m3u8')
        if (!fs.existsSync(playlistPath)) {
          response.writeHead(404)
          response.end()
          return
        }
        const payload = Buffer.from(portablePlaylist(fs.readFileSync(playlistPath, 'utf8')))
        response.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Content-Length': payload.length,
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        })
        response.end(request.method === 'HEAD' ? undefined : payload)
        return
      }
      const segmentPath = path.resolve(dir, hls.name)
      const relative = path.relative(path.resolve(dir), segmentPath)
      if (relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(segmentPath)) {
        response.writeHead(404)
        response.end()
        return
      }
      this._serveLocalFile(request, response, segmentPath, 'video/MP2T')
    } catch (error) {
      if (response.headersSent || response.writableEnded) return
      if (!error?.replaced) {
        this.onError(
          hls.infoHash,
          error?.message || 'Could not start playback on this screen.',
        )
      }
      response.writeHead(error?.replaced ? 409 : 500)
      response.end()
    }
  }

  _ensureHls(infoHash, fileIndex, seek) {
    const key = `${infoHash}:${fileIndex}`
    const bucket = Math.floor(Math.max(0, Number(seek) || 0))
    const existing = this.hlsJobs.get(key)
    if (existing && existing.bucket === bucket && !existing.failed) return existing.ready

    for (const other of [...this.hlsJobs.keys()]) {
      if (other === key) continue
      const [hash, index] = other.split(':')
      this._stop(other)
      removeHlsDirectory(hash, index)
    }
    this._stop(key)
    const dir = hlsDirectory(infoHash, fileIndex)
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      console.error('[hls] could not reset playlist', error)
    }
    fs.mkdirSync(dir, { recursive: true })
    const job = this.jobs.get(key)
    if (!job) {
      return Promise.reject(appError('ffmpeg', 'Could not open the video for playback.'))
    }
    if (typeof job.prepareSeek === 'function') {
      try {
        job.prepareSeek(bucket)
      } catch (error) {
        console.error('[transcode] seek priority failed', error)
      }
    }

    const entry = {
      bucket,
      failed: false,
      settled: false,
      timer: null,
      reject: null,
      ready: null,
    }
    entry.ready = new Promise((resolve, reject) => {
      entry.reject = reject
      const started = Date.now()
      entry.timer = setInterval(() => {
        if (entry.settled) return
        const playlistPath = path.join(dir, 'index.m3u8')
        let text = ''
        try {
          if (fs.existsSync(playlistPath)) text = fs.readFileSync(playlistPath, 'utf8')
        } catch {
          return
        }
        if (/#EXTINF/.test(text)) {
          entry.settled = true
          clearInterval(entry.timer)
          resolve()
          return
        }
        if (Date.now() - started > 45000) {
          this._failHls(
            key,
            entry,
            appError('ffmpeg', 'Could not start playback on this screen.'),
          )
        }
      }, 200)
    })
    this.hlsJobs.set(key, entry)
    try {
      const command = this._spawnHls(job, bucket, dir, infoHash, fileIndex, (error) => {
        if (entry.settled) {
          this.onError(
            infoHash,
            'Could not optimize this file for playback. The transcoder failed before the video could start.',
          )
          return
        }
        this._failHls(key, entry, error)
      })
      this.commands.set(key, command)
    } catch (error) {
      this._failHls(key, entry, error)
    }
    return entry.ready
  }

  _failHls(key, entry, error) {
    if (!entry || entry.settled) return
    entry.settled = true
    entry.failed = true
    if (entry.timer) clearInterval(entry.timer)
    if (this.hlsJobs.get(key) === entry) this.hlsJobs.delete(key)
    const command = this.commands.get(key)
    if (command) {
      this.commands.delete(key)
      try {
        command.kill('SIGKILL')
      } catch {
        // The process already exited.
      }
    }
    const wrapped = error?.code ? error : appError('ffmpeg', error?.message || 'Playback failed.')
    entry.reject?.(wrapped)
  }

  _spawnHls(job, seek, dir, infoHash, fileIndex, onFail) {
    const ffmpegCommand = getFfmpeg()
    if (!job.inputUrl) {
      throw appError('ffmpeg', 'Could not open the video for playback.')
    }
    const command = ffmpegCommand(job.inputUrl)
    const inputOptions = []
    // -ss before -re so the phone starts at the resume point instead of
    // reading the file from the beginning in real time.
    if (seek > 0.25) inputOptions.push('-ss', String(seek))
    inputOptions.push(
      '-re',
      '-rw_timeout',
      '8000000',
      '-analyzeduration',
      '10000000',
      '-probesize',
      '10000000',
    )
    command.inputOptions(inputOptions)

    const playlist = path.join(dir, 'index.m3u8').replaceAll('\\', '/')
    const segments = path.join(dir, 'seg%05d.ts').replaceAll('\\', '/')
    const outputOptions = [
      '-map',
      '0:v:0',
      '-max_muxing_queue_size',
      '1024',
      '-avoid_negative_ts',
      'make_zero',
      '-hls_time',
      '4',
      '-hls_list_size',
      '0',
      '-hls_playlist_type',
      'event',
      '-hls_flags',
      'independent_segments+append_list+temp_file',
      '-hls_segment_filename',
      segments,
    ]
    if (job.probe.audioCodec) outputOptions.splice(2, 0, '-map', '0:a:0?')
    command.format('hls').outputOptions(outputOptions)

    if (job.probe.copyVideo) {
      command.videoCodec('copy')
    } else {
      command.videoCodec('libx264').outputOptions([
        '-preset',
        'veryfast',
        '-tune',
        'zerolatency',
        '-crf',
        '23',
        '-pix_fmt',
        'yuv420p',
        '-g',
        '48',
      ])
      if (job.probe.height > 1080) command.videoFilters('scale=-2:1080')
    }

    // MPEG-TS on a phone wants AAC. Copying AAC out of an MKV often will not.
    if (!job.probe.audioCodec) command.noAudio()
    else command.audioCodec('aac').audioBitrate('160k').outputOptions(['-ac', '2'])

    command.output(playlist)
    watchMediaStart(command, seek, infoHash, fileIndex, this.onMediaStart)
    command.on('error', (error) => {
      if (ignoredFfmpegError(error)) return
      console.error('[ffmpeg]', error)
      if (onFail) onFail(error)
    })
    command.run()
    return command
  }

  _serveLocalFile(request, response, filePath, contentType) {
    const stat = fs.statSync(filePath)
    const range = /^bytes=(\d+)-(\d*)$/.exec(String(request.headers.range || ''))
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1
      if (start > end || start >= stat.size) {
        response.writeHead(416, { 'Content-Range': `bytes */${stat.size}` })
        response.end()
        return
      }
      response.writeHead(206, {
        'Content-Type': contentType,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*',
      })
      if (request.method === 'HEAD') {
        response.end()
        return
      }
      fs.createReadStream(filePath, { start, end }).pipe(response)
      return
    }
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
    })
    if (request.method === 'HEAD') {
      response.end()
      return
    }
    fs.createReadStream(filePath).pipe(response)
  }

  _spawn(job, seek, response, infoHash, fileIndex) {
    const ffmpegCommand = getFfmpeg()
    if (!job.inputUrl) {
      throw appError('ffmpeg', 'Could not open the video for playback.')
    }
    const command = ffmpegCommand(job.inputUrl)
    const inputOptions = []
    // -ss before -i range-requests that timestamp. Reconnect is left off:
    // retrying a local torrent URL waits forever when a piece is missing.
    if (seek > 0.25) {
      inputOptions.push('-ss', String(seek))
      if (job.probe.copyVideo || job.probe.copyAudio) inputOptions.push('-noaccurate_seek')
    }
    inputOptions.push(
      '-rw_timeout',
      '8000000',
      '-analyzeduration',
      '10000000',
      '-probesize',
      '10000000',
    )
    command.inputOptions(inputOptions)

    const outputOptions = [...DESKTOP_MP4_OPTIONS, '-map', '0:v:0']
    if (job.probe.audioCodec) outputOptions.push('-map', '0:a:0?')
    command.format('mp4').outputOptions(outputOptions)

    if (job.probe.copyVideo) {
      command.videoCodec('copy')
    } else {
      command.videoCodec('libx264').outputOptions([
        '-preset',
        'veryfast',
        '-tune',
        'zerolatency',
        '-crf',
        '23',
        '-pix_fmt',
        'yuv420p',
        '-g',
        '48',
      ])
      if (job.probe.height > 1080) command.videoFilters('scale=-2:1080')
    }

    if (!job.probe.audioCodec) command.noAudio()
    else if (job.probe.copyAudio) command.audioCodec('copy')
    else command.audioCodec('aac').audioBitrate('160k').outputOptions(['-ac', '2'])

    command.on('error', (error) => {
      if (ignoredFfmpegError(error)) return
      console.error('[ffmpeg]', error)
      this.onError(
        infoHash,
        'Could not optimize this file for playback. The transcoder failed before the video could start.',
      )
      if (!response.writableEnded) response.destroy()
    })

    response.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    })
    command.pipe(response, { end: true })
    return command
  }
}

module.exports = {
  DESKTOP_MP4_OPTIONS,
  TranscodeServer,
  getFfmpeg,
  parseHlsPath,
  portablePlaylist,
  probeFile,
}
