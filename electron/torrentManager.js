const fs = require('fs')
const path = require('path')
const WebTorrent = require('webtorrent')
const {
  DirectServer,
  chooseVideoFiles,
  directStreamUrl,
  prioritizePlayback,
} = require('./streamServer')
const { fetchEnglishSubtitle, movieHash, subtitleQueryForFile } = require('./opensubtitles')
const { loadEnglishSubtitle, parseVtt, srtToVtt } = require('./subtitles')
const { TranscodeServer, probeFile } = require('./transcodeServer')

const MAGNET_PATTERN = /^magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}/
const NO_PEERS =
  'No peers found after 20 seconds. This torrent may be dead, or the network is blocking DHT.'
// WebTorrent 1.9 asks router.bittorrent.com and router.utorrent.com first.
// Those hosts no longer answer, and dht.transmissionbt.com answers with
// unusable nodes, so a magnet with no live tracker never sees a peer.
// libtorrent's bootstrap still returns a real routing table. Stremio uses it.
const DHT_BOOTSTRAP = ['dht.libtorrent.org:25401']
// Added only to public torrents. Private torrents keep their own announce list.
const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://explodie.org:6969/announce',
  'udp://exodus.desync.com:6969/announce',
  'https://tracker.tamersunion.org:443/announce',
]
const NO_VIDEO = 'This torrent does not contain a playable video file.'
const INVALID_LINK =
  'That does not look like a magnet link. Paste a magnet:?xt=urn:btih:… link, a .torrent URL, or drop a .torrent file.'

function appError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function classifyInput(input) {
  const value = String(input || '').trim()
  if (!value || value.length > 8000) {
    return { error: appError('invalid-magnet', INVALID_LINK) }
  }
  if (/^magnet:/i.test(value)) {
    if (!MAGNET_PATTERN.test(value)) {
      return { error: appError('invalid-magnet', INVALID_LINK) }
    }
    return { value }
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { error: appError('invalid-magnet', INVALID_LINK) }
      }
      return { value: url.toString() }
    } catch {
      return { error: appError('invalid-magnet', INVALID_LINK) }
    }
  }
  if (
    path.isAbsolute(value) &&
    value.toLowerCase().endsWith('.torrent') &&
    fs.existsSync(value) &&
    fs.statSync(value).isFile()
  ) {
    return { value }
  }
  return { error: appError('invalid-magnet', INVALID_LINK) }
}

function cacheFolder(torrent) {
  return path.join(torrent.path, `${torrent.name} - ${torrent.infoHash.slice(0, 8)}`)
}

class TorrentManager {
  constructor({ getCacheDir, send, getSubtitleContext }) {
    this.getCacheDir = getCacheDir
    this.send = send
    this.getSubtitleContext = getSubtitleContext || (() => ({}))
    global.WEBTORRENT_ANNOUNCE = PUBLIC_TRACKERS
    this.client = new WebTorrent({
      dht: { bootstrap: DHT_BOOTSTRAP },
      utp: false,
      webSeeds: true,
    })
    this.client.on('error', (error) => {
      console.error('[webtorrent]', error)
    })
    this.direct = new DirectServer()
    this.transcode = new TranscodeServer({
      onError: (infoHash, message) => {
        this.send('torrent:error', {
          infoHash,
          error: { code: 'ffmpeg', message },
        })
      },
      onMediaStart: (infoHash, fileIndex, actualStart, requested) => {
        this.send('playback:clock', {
          infoHash,
          fileIndex,
          actualStart,
          requested,
        })
      },
    })
    this.activeFile = new Map()
    this.addedAt = new Map()
    this.peerWarned = new Set()
    this.statsTimer = setInterval(() => this._broadcastStats(), 1000)
  }

  add(input) {
    const classified = classifyInput(input)
    if (classified.error) return Promise.reject(classified.error)

    const existing = this._existing(classified.value)
    if (existing) return this._whenReady(existing)

    return new Promise((resolve, reject) => {
      let settled = false
      let peerTimer
      let metadataTimer
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(peerTimer)
        clearTimeout(metadataTimer)
        if (error) reject(error)
        else resolve(value)
      }

      let torrent
      try {
        torrent = this.client.add(
          classified.value,
          { path: this.getCacheDir(), addUID: true },
          (readyTorrent) => {
            this._whenReady(readyTorrent).then(
              (summary) => finish(null, summary),
              (error) => finish(error),
            )
          },
        )
      } catch (error) {
        finish(this._normalizeError(error))
        return
      }

      if (torrent.infoHash) this.addedAt.set(torrent.infoHash, Date.now())
      torrent.once('error', (error) => {
        if (/duplicate torrent/i.test(String(error?.message))) return
        finish(this._normalizeError(error))
      })

      peerTimer = setTimeout(() => {
        if (torrent.ready || torrent.done || torrent.numPeers > 0) return
        finish(appError('no-peers', NO_PEERS))
      }, 20000)

      metadataTimer = setTimeout(() => {
        if (torrent.ready || torrent.done) return
        finish(appError('no-peers', NO_PEERS))
      }, 60000)
    })
  }

  _whenReady(torrent) {
    if (torrent.ready) {
      try {
        return Promise.resolve(this._summary(torrent))
      } catch (error) {
        return Promise.reject(error)
      }
    }
    return new Promise((resolve, reject) => {
      const onReady = () => {
        torrent.removeListener('error', onError)
        try {
          resolve(this._summary(torrent))
        } catch (error) {
          reject(error)
        }
      }
      const onError = (error) => {
        torrent.removeListener('ready', onReady)
        reject(this._normalizeError(error))
      }
      torrent.once('ready', onReady)
      torrent.once('error', onError)
    })
  }

  async selectFile(infoHash, fileIndex) {
    const torrent = this.client.get(infoHash)
    if (!torrent?.ready) {
      throw appError('unknown', 'That torrent is not loaded yet.')
    }
    const file = torrent.files[fileIndex]
    if (!file) throw appError('no-playable-file', NO_VIDEO)

    this._focus(torrent)
    prioritizePlayback(torrent, file)
    const probe = await probeFile(file, torrent)
    prioritizePlayback(torrent, file)
    this.activeFile.set(torrent.infoHash, file)

    const duration = probe.duration
    const directPort = await this.direct.ensure(torrent)
    const inputUrl = directStreamUrl(directPort, fileIndex)
    this._prepareSubtitles(torrent, file, probe, inputUrl, fileIndex)
    if (probe.mode === 'direct') {
      return {
        mode: 'direct',
        delivery: 'direct',
        streamUrl: inputUrl,
        duration,
      }
    }

    const port = await this.transcode.ensure()
    this.transcode.register(torrent.infoHash, fileIndex, {
      file,
      probe,
      inputUrl,
      prepareSeek: (seconds) => this._prioritizeTime(torrent, file, seconds, duration),
    })
    return {
      mode: 'transcode',
      delivery: probe.delivery || 'transcode',
      streamUrl: this.transcode.streamUrl(torrent.infoHash, fileIndex),
      duration,
    }
  }

  _prioritizeTime(torrent, file, seconds, duration) {
    const pieceLength = torrent.pieceLength || 1
    const last = Math.max(0, torrent.pieces.length - 1)
    const ratio =
      duration > 0 ? Math.min(0.995, Math.max(0, Number(seconds) / duration)) : 0
    const byte = file.offset + Math.floor(file.length * ratio)
    const piece = Math.min(last, Math.max(0, Math.floor(byte / pieceLength)))
    try {
      file.select()
    } catch {
      // The file is already selected.
    }
    if (typeof torrent.critical === 'function') {
      torrent.critical(Math.max(0, piece - 1), Math.min(last, piece + 12))
    }
  }

  _prepareSubtitles(torrent, file, probe, inputUrl, fileIndex) {
    const token = (this.subtitleToken || 0) + 1
    this.subtitleToken = token
    const infoHash = torrent.infoHash
    let queryLabel = 'English'
    loadEnglishSubtitle({
      files: torrent.files,
      videoFile: file,
      embeddedTracks: probe.subtitles || [],
      inputUrl,
    })
      .catch((error) => {
        console.error('[subtitles]', error)
        return ''
      })
      .then(async (vtt) => {
        if (this.subtitleToken !== token) return ''
        if (vtt) return vtt
        const context = this.getSubtitleContext(infoHash) || {}
        if (!context.apiKey) return ''
        const query = subtitleQueryForFile({
          fileName: file.path || file.name,
          torrentName: torrent.name,
          context,
        })
        if (query && torrent.path && file.path) {
          const hashed = movieHash(path.join(torrent.path, file.path), file.length)
          if (hashed) {
            query.moviehash = hashed.hash
            query.moviebytesize = hashed.size
          }
        }
        const downloaded = await fetchEnglishSubtitle(query, context.apiKey)
        if (!downloaded) return ''
        queryLabel = query?.episode ? `English · S${query.season} E${query.episode}` : 'English'
        return downloaded.includes('WEBVTT') ? downloaded : srtToVtt(downloaded)
      })
      .then((vtt) => {
        if (!vtt || this.subtitleToken !== token) return
        const cues = parseVtt(vtt)
        if (cues.length === 0) return
        this.send('subtitles:ready', {
          infoHash,
          fileIndex,
          label: queryLabel,
          cues,
        })
      })
      .catch((error) => {
        console.error('[subtitles]', error)
      })
  }

  remove(infoHash, { deleteFiles }) {
    this.direct.close(infoHash)
    this.transcode.unregister(infoHash)
    this.activeFile.delete(infoHash)
    this.peerWarned.delete(infoHash)
    const torrent = this.client.get(infoHash)
    if (!torrent) return Promise.resolve()
    return new Promise((resolve) => {
      this.client.remove(infoHash, { destroyStore: Boolean(deleteFiles) }, () => resolve())
    })
  }

  isMediaPort(port) {
    if (!port) return false
    if (port === this.transcode.port) return true
    return [...this.direct.servers.values()].some((entry) => entry.port === port)
  }

  has(infoHash) {
    return Boolean(this.client.get(infoHash))
  }

  shutdown({ library, keepCache }) {
    clearInterval(this.statsTimer)
    this.transcode.killAll()
    this.direct.closeAll()
    const torrents = [...this.client.torrents]
    return new Promise((resolve) => {
      const destroyClient = () => {
        try {
          this.client.destroy(() => resolve())
        } catch {
          resolve()
        }
      }
      if (torrents.length === 0) {
        destroyClient()
        return
      }
      let pending = torrents.length
      for (const torrent of torrents) {
        const saved = Boolean(library[torrent.infoHash])
        const deleteFiles = !(saved && keepCache)
        try {
          this.client.remove(torrent.infoHash, { destroyStore: deleteFiles }, () => {
            pending -= 1
            if (pending === 0) destroyClient()
          })
        } catch {
          pending -= 1
          if (pending === 0) destroyClient()
        }
      }
    })
  }

  _existing(id) {
    try {
      return this.client.get(id)
    } catch {
      return null
    }
  }

  _summary(torrent) {
    if (!this.addedAt.has(torrent.infoHash)) this.addedAt.set(torrent.infoHash, Date.now())
    const chosen = chooseVideoFiles(torrent)
    return {
      infoHash: torrent.infoHash,
      name: torrent.name,
      magnetURI: torrent.magnetURI,
      cachePath: cacheFolder(torrent),
      ...chosen,
    }
  }

  _focus(torrent) {
    for (const other of this.client.torrents) {
      if (other.infoHash !== torrent.infoHash) {
        this._pause(other)
        continue
      }
      other.resume()
      // _pause deselects every piece to priority 0 and resume() does not
      // re-select them, so a paused-then-resumed torrent could sit idle with
      // no selection until playback runs prioritizePlayback. Re-select the
      // whole torrent at normal priority; prioritizePlayback narrows it again.
      if (torrent.pieces.length > 0) {
        try {
          torrent.select(0, torrent.pieces.length - 1, 0)
        } catch {
          // Selection failures here are non-fatal; playback re-selects below.
        }
      }
    }
  }

  _pause(torrent) {
    const last = torrent.pieces.length - 1
    if (last >= 0) {
      try {
        torrent.deselect(0, last, 0)
      } catch {
        // Already idle.
      }
    }
    for (const wire of [...(torrent.wires || [])]) {
      try {
        wire.destroy()
      } catch {
        // Peer already left.
      }
    }
    torrent.pause()
  }

  _broadcastStats() {
    const now = Date.now()
    for (const torrent of this.client.torrents) {
      const file = this.activeFile.get(torrent.infoHash)
      const progress = file ? file.progress : torrent.progress
      const downloaded = file ? file.downloaded : torrent.downloaded
      const total = file ? file.length : torrent.length || 0
      this.send('torrent:stats', {
        infoHash: torrent.infoHash,
        downloadSpeed: torrent.downloadSpeed,
        numPeers: torrent.numPeers,
        progress,
        downloaded,
        total,
        paused: Boolean(torrent.paused),
      })

      const started = this.addedAt.get(torrent.infoHash) || now
      const noData = downloaded === 0 && !torrent.done && progress < 1
      if (
        noData &&
        torrent.numPeers === 0 &&
        now - started >= 20000 &&
        !this.peerWarned.has(torrent.infoHash)
      ) {
        this.peerWarned.add(torrent.infoHash)
        this.send('torrent:error', {
          infoHash: torrent.infoHash,
          error: { code: 'no-peers', message: NO_PEERS },
        })
      }
    }
  }

  _normalizeError(error) {
    if (error?.code) return error
    const message = String(error?.message || error || 'Could not add that torrent.')
    if (/no peers|timed out/i.test(message)) return appError('no-peers', NO_PEERS)
    if (/invalid|magnet|parse/i.test(message)) return appError('invalid-magnet', INVALID_LINK)
    return appError('unknown', message)
  }
}

module.exports = {
  TorrentManager,
  classifyInput,
  MAGNET_PATTERN,
  DHT_BOOTSTRAP,
  PUBLIC_TRACKERS,
}
