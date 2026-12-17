const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { URL } = require('url')

const PORT = 4780
const COOKIE = 'lumen_session'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
}

function lanAddresses() {
  const found = []
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      const v4 = entry.family === 'IPv4' || entry.family === 4
      if (!v4 || entry.internal) continue
      found.push(entry.address)
    }
  }
  found.sort((a, b) => Number(b.startsWith('192.168.')) - Number(a.startsWith('192.168.')))
  return found
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new Error('Request is too large.'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (!chunks.length) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('Invalid JSON.'))
      }
    })
    request.on('error', reject)
  })
}

function cookieValue(request) {
  const header = String(request.headers.cookie || '')
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name === COOKIE) return decodeURIComponent(rest.join('='))
  }
  return ''
}

function isLocalTarget(target) {
  try {
    const url = new URL(target)
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  } catch {
    return false
  }
}

function publicSettings(settings) {
  const next = { ...(settings || {}) }
  next.tmdbApiKey = ''
  next.opensubtitlesApiKey = ''
  next.prowlarrConfigured = Boolean(String(settings?.prowlarrApiKey || '').trim())
  next.prowlarrApiKey = ''
  return next
}

function toPhoneStreamUrl(result, host, token) {
  let local = result.streamUrl
  if (result.mode === 'transcode') {
    try {
      const url = new URL(local)
      const infoHash = (url.searchParams.get('infoHash') || '').toLowerCase()
      const file = url.searchParams.get('file') || '0'
      const seconds = url.searchParams.get('t') || '0'
      const port = url.port
      if (/^[a-f0-9]{40}$/.test(infoHash) && /^\d+$/.test(file) && /^\d+$/.test(port)) {
        const playlist = new URL(`http://${host}/hls/${infoHash}/${file}/index.m3u8`)
        playlist.searchParams.set('k', token)
        playlist.searchParams.set('t', seconds)
        playlist.searchParams.set('port', port)
        return playlist.href
      }
    } catch {
      // Keep the desktop stream URL if it cannot be rewritten.
    }
  }
  return `http://${host}/media?k=${encodeURIComponent(token)}&src=${encodeURIComponent(local)}`
}

function parsePhoneHlsPath(pathname) {
  const match = /^\/hls\/([a-f0-9]{40})\/(\d+)\/(index\.m3u8|seg\d+\.ts)$/i.exec(pathname || '')
  if (!match) return null
  return {
    infoHash: match[1].toLowerCase(),
    file: match[2],
    name: /^index\.m3u8$/i.test(match[3]) ? 'index.m3u8' : match[3],
  }
}

function phoneHlsUrl(host, token, port, infoHash, file, name) {
  const url = new URL(`http://${host}/hls/${infoHash}/${file}/${name}`)
  url.searchParams.set('k', token)
  url.searchParams.set('port', String(port))
  return url.href
}

function rewritePhonePlaylist(text, { host, token, port, infoHash, file }) {
  const segment = (name) => {
    const base = path.basename(String(name || '').replaceAll('\\', '/'))
    if (!/^(seg\d+\.ts|init\.mp4)$/.test(base)) return ''
    return phoneHlsUrl(host, token, port, infoHash, file, base)
  }
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => {
      if (!line || line.startsWith('#')) {
        return line.replace(/URI="([^"]*)"/g, (full, uri) => {
          const next = segment(uri)
          return next ? `URI="${next}"` : full
        })
      }
      const next = segment(line.trim())
      return next || line
    })
    .join('\n')
}

function rewritePlaylist(text, playlistUrl, toPublic) {
  let base
  try {
    base = new URL(playlistUrl)
  } catch {
    return String(text || '')
  }
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => {
      if (!line || line.startsWith('#')) {
        return line.replace(/URI="([^"]*)"/g, (full, uri) => {
          const absolute = resolveAgainst(uri, base)
          if (!absolute || !isLocalTarget(absolute)) return full
          return `URI="${toPublic(absolute)}"`
        })
      }
      const absolute = resolveAgainst(line.trim(), base)
      if (!absolute || !isLocalTarget(absolute)) return line
      return toPublic(absolute)
    })
    .join('\n')
}

function resolveAgainst(value, base) {
  try {
    return new URL(value, base).href
  } catch {
    return ''
  }
}

function startRemoteServer({ token, distDir, api, onListen, isMediaPort = () => true }) {
  const clients = new Set()

  function broadcast(channel, payload) {
    const chunk = `event: ${channel}\ndata: ${JSON.stringify(payload)}\n\n`
    for (const client of clients) {
      try {
        client.write(chunk)
      } catch {
        clients.delete(client)
      }
    }
  }

  function authorized(request, url) {
    return (
      url.searchParams.get('k') === token ||
      request.headers['x-lumen-token'] === token ||
      cookieValue(request) === token
    )
  }

  function sendJson(response, status, body, extraHeaders) {
    const payload = JSON.stringify(body)
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      ...(extraHeaders || {}),
    })
    response.end(payload)
  }

  function proxyMedia(request, response, url) {
    const target = url.searchParams.get('src')
    // Only Lumen's own stream servers, never other local services on this PC.
    if (!isLocalTarget(target) || !isMediaPort(Number(new URL(target).port))) {
      response.writeHead(403)
      response.end()
      return
    }
    const upstreamUrl = new URL(target)
    const outerTime = url.searchParams.get('t')
    if (outerTime != null) upstreamUrl.searchParams.set('t', outerTime)
    const headers = { host: upstreamUrl.host }
    if (request.headers.range) headers.range = request.headers.range
    const playlist = upstreamUrl.pathname.endsWith('.m3u8')
    const upstream = http.request(
      upstreamUrl,
      { method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers },
      (incoming) => {
        const contentType = String(incoming.headers['content-type'] || '')
        const rewrite = playlist || contentType.includes('mpegurl')
        if (!rewrite || (incoming.statusCode || 200) >= 400) {
          const forward = {}
          for (const name of [
            'content-type',
            'content-length',
            'content-range',
            'accept-ranges',
            'cache-control',
          ]) {
            if (incoming.headers[name]) forward[name] = incoming.headers[name]
          }
          response.writeHead(incoming.statusCode || 200, forward)
          if (request.method === 'HEAD') {
            response.end()
            incoming.resume()
            return
          }
          incoming.pipe(response)
          return
        }
        const chunks = []
        incoming.on('data', (chunk) => chunks.push(chunk))
        incoming.on('end', () => {
          const body = rewritePlaylist(Buffer.concat(chunks).toString('utf8'), upstreamUrl.href, (local) =>
            `http://${request.headers.host}/media?k=${encodeURIComponent(token)}&src=${encodeURIComponent(local)}`,
          )
          const payload = Buffer.from(body)
          response.writeHead(incoming.statusCode || 200, {
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Content-Length': payload.length,
            'Cache-Control': 'no-store',
          })
          response.end(request.method === 'HEAD' ? undefined : payload)
        })
      },
    )
    const fail = () => {
      if (!response.headersSent) response.writeHead(502)
      response.end()
    }
    upstream.on('error', fail)
    // IncomingMessage "close" fires as soon as the GET is parsed, before any
    // video bytes are sent. Destroying there cuts the phone stream immediately.
    response.on('close', () => upstream.destroy())
    upstream.end()
  }

  function proxyPhoneHls(request, response, url, route) {
    const port = Number(url.searchParams.get('port'))
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !isMediaPort(port)) {
      response.writeHead(403)
      response.end()
      return
    }
    const local = new URL(
      `http://127.0.0.1:${port}/hls/${route.infoHash}/${route.file}/${route.name}`,
    )
    if (route.name === 'index.m3u8') local.searchParams.set('t', url.searchParams.get('t') || '0')
    const headers = { host: local.host }
    if (request.headers.range) headers.range = request.headers.range
    const upstream = http.request(
      local,
      { method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers },
      (incoming) => {
        if (route.name !== 'index.m3u8' || (incoming.statusCode || 200) >= 400) {
          const forward = {}
          for (const name of [
            'content-type',
            'content-length',
            'content-range',
            'accept-ranges',
            'cache-control',
          ]) {
            if (incoming.headers[name]) forward[name] = incoming.headers[name]
          }
          response.writeHead(incoming.statusCode || 200, forward)
          if (request.method === 'HEAD') {
            response.end()
            incoming.resume()
            return
          }
          incoming.pipe(response)
          return
        }
        const chunks = []
        incoming.on('data', (chunk) => chunks.push(chunk))
        incoming.on('end', () => {
          if (response.writableEnded) return
          const body = rewritePhonePlaylist(Buffer.concat(chunks).toString('utf8'), {
            host: request.headers.host,
            token,
            port,
            infoHash: route.infoHash,
            file: route.file,
          })
          const payload = Buffer.from(body)
          response.writeHead(incoming.statusCode || 200, {
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Content-Length': payload.length,
            'Cache-Control': 'no-store',
          })
          response.end(request.method === 'HEAD' ? undefined : payload)
        })
      },
    )
    upstream.setTimeout(0)
    const fail = () => {
      if (!response.headersSent) response.writeHead(502)
      if (!response.writableEnded) response.end()
    }
    upstream.on('error', fail)
    response.on('close', () => upstream.destroy())
    upstream.end()
  }

  function serveFile(response, filePath) {
    const ext = path.extname(filePath).toLowerCase()
    const type = TYPES[ext] || 'application/octet-stream'
    fs.readFile(filePath, (error, data) => {
      if (error) {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200, {
        'Content-Type': type,
        'Content-Length': data.length,
        'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
      })
      response.end(data)
    })
  }

  const server = http.createServer(async (request, response) => {
    let url
    try {
      url = new URL(request.url || '/', 'http://127.0.0.1')
    } catch {
      response.writeHead(400)
      response.end()
      return
    }

    if (!authorized(request, url)) {
      sendJson(response, 401, { ok: false, error: { code: 'unknown', message: 'Open the phone link from this computer.' } })
      return
    }

    const cookie =
      url.searchParams.get('k') === token
        ? { 'Set-Cookie': `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax` }
        : undefined

    try {
      if (url.pathname === '/media') {
        proxyMedia(request, response, url)
        return
      }
      const phoneHls = parsePhoneHlsPath(url.pathname)
      if (phoneHls) {
        proxyPhoneHls(request, response, url, phoneHls)
        return
      }
      if (url.pathname === '/api/events') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          ...(cookie || {}),
        })
        response.write(': ok\n\n')
        clients.add(response)
        request.on('close', () => clients.delete(response))
        return
      }
      if (url.pathname === '/api/library' && request.method === 'GET') {
        sendJson(response, 200, await api.getLibrary(), cookie)
        return
      }
      if (url.pathname === '/api/watchlist' && request.method === 'GET') {
        sendJson(response, 200, await api.getWatchlist(), cookie)
        return
      }
      if (url.pathname === '/api/settings' && request.method === 'GET') {
        sendJson(response, 200, publicSettings(await api.getSettings()), cookie)
        return
      }
      if (url.pathname === '/api/phone-links' && request.method === 'GET') {
        sendJson(response, 200, await api.getPhoneLinks(), cookie)
        return
      }
      if (request.method === 'POST') {
        const body = await readBody(request)
        if (url.pathname === '/api/torrent') {
          const result = await api.addTorrent(body.input)
          sendJson(response, 200, result, cookie)
          return
        }
        if (url.pathname === '/api/search') {
          sendJson(response, 200, await api.search(body.query), cookie)
          return
        }
        if (url.pathname === '/api/search/open') {
          sendJson(response, 200, await api.openSearchResult(body.id), cookie)
          return
        }
        if (url.pathname === '/api/select') {
          const result = await api.selectFile(body.infoHash, body.fileIndex)
          if (result?.ok && result.streamUrl && request.headers.host) {
            result.streamUrl = toPhoneStreamUrl(result, request.headers.host, token)
          }
          sendJson(response, 200, result, cookie)
          return
        }
        if (url.pathname === '/api/remove') {
          sendJson(response, 200, await api.removeTorrent(body.infoHash), cookie)
          return
        }
        if (url.pathname === '/api/library') {
          sendJson(response, 200, await api.upsertLibrary(body), cookie)
          return
        }
        if (url.pathname === '/api/library/remove') {
          sendJson(response, 200, await api.removeLibraryEntry(body.infoHash), cookie)
          return
        }
        if (url.pathname === '/api/watchlist') {
          sendJson(response, 200, await api.toggleWatchlist(body.infoHash), cookie)
          return
        }
        if (url.pathname === '/api/settings') {
          const partial = { ...(body || {}) }
          delete partial.tmdbApiKey
          delete partial.opensubtitlesApiKey
          delete partial.prowlarrApiKey
          delete partial.prowlarrUrl
          delete partial.prowlarrConfigured
          delete partial.cacheDir
          sendJson(response, 200, publicSettings(await api.updateSettings(partial)), cookie)
          return
        }
        if (url.pathname === '/api/progress') {
          await api.saveProgress(body)
          sendJson(response, 200, { ok: true }, cookie)
          return
        }
      }

      const relative = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '')
      const root = path.resolve(distDir)
      const filePath = path.resolve(root, relative)
      const fromRoot = path.relative(root, filePath)
      if (fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) {
        response.writeHead(403)
        response.end()
        return
      }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        if (cookie) response.setHeader('Set-Cookie', cookie['Set-Cookie'])
        serveFile(response, filePath)
        return
      }
      const indexPath = path.join(distDir, 'index.html')
      if (cookie) response.setHeader('Set-Cookie', cookie['Set-Cookie'])
      serveFile(response, indexPath)
    } catch (error) {
      sendJson(response, 500, {
        ok: false,
        error: { code: 'unknown', message: error.message || 'Something went wrong.' },
      })
    }
  })

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      try {
        client.write(': ping\n\n')
      } catch {
        clients.delete(client)
      }
    }
  }, 20000)
  heartbeat.unref?.()

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.requestTimeout = 0
    server.timeout = 0
    server.listen(PORT, '0.0.0.0', () => {
      server.removeListener('error', reject)
      const addresses = lanAddresses()
      const links = addresses.map((address) => `http://${address}:${PORT}/?k=${token}`)
      if (onListen) onListen(links)
      resolve({
        broadcast,
        links,
        close() {
          clearInterval(heartbeat)
          for (const client of clients) client.end()
          server.close()
        },
      })
    })
  })
}

module.exports = {
  PORT,
  isLocalTarget,
  lanAddresses,
  publicSettings,
  rewritePhonePlaylist,
  rewritePlaylist,
  startRemoteServer,
  toPhoneStreamUrl,
}
