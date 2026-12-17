const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const RESULT_TTL_MS = 10 * 60 * 1000
const MAX_TORRENT_BYTES = 2_000_000

function appError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function safeMessage(text) {
  return String(text || '')
    .replace(/apikey=[^&\s]+/gi, 'apikey=redacted')
    .replace(/[\u0000-\u001f]/g, ' ')
    .slice(0, 240)
}

function normalizeBase(value) {
  let url
  try {
    url = new URL(String(value || '').trim())
  } catch {
    throw appError('unknown', 'The Prowlarr address is not a valid URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw appError('unknown', 'Prowlarr has to be an http or https address on this PC.')
  }
  if (url.username || url.password) {
    throw appError('unknown', 'Put the Prowlarr API key in the key field, not in the address.')
  }
  url.hash = ''
  url.search = ''
  url.pathname = url.pathname.replace(/\/+$/, '')
  return url
}

function isPrivateHost(hostname) {
  const host = String(hostname || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true
  }
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true
  }
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const parts = match.slice(1).map(Number)
  if (parts.some((part) => part > 255)) return true
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

function assertFetchable(target, allowedOrigin) {
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw appError('unknown', 'Prowlarr returned a link Lumen will not open.')
  }
  if (target.origin === allowedOrigin) return
  if (isPrivateHost(target.hostname)) {
    throw appError('unknown', 'Prowlarr returned a link on a private address. Lumen will not open it.')
  }
}

function chooseLink(hit) {
  const protocol = String(hit?.protocol || 'torrent').toLowerCase()
  if (protocol && protocol !== 'torrent') return null
  const magnet = String(hit?.magnetUrl || '').trim()
  if (/^magnet:\?xt=urn:btih:[a-z0-9]{32,40}/i.test(magnet)) {
    return { kind: 'magnet', value: magnet }
  }
  const hash = String(hit?.infoHash || '').trim().toLowerCase()
  if (/^[a-f0-9]{40}$/.test(hash)) {
    const name = encodeURIComponent(String(hit?.title || 'video').slice(0, 180))
    return { kind: 'magnet', value: `magnet:?xt=urn:btih:${hash}&dn=${name}` }
  }
  const download = String(hit?.downloadUrl || '').trim()
  if (/^https?:\/\//i.test(download)) return { kind: 'download', value: download }
  return null
}

function presentHit(hit, id) {
  return {
    id,
    title: safeMessage(hit?.title || 'Untitled') || 'Untitled',
    size: Math.max(0, Number(hit?.size) || 0),
    seeders: Math.max(0, Number(hit?.seeders) || 0),
    indexer: safeMessage(hit?.indexer || ''),
  }
}

function createProwlarrSearch({ fetchImpl, now } = {}) {
  const pending = new Map()
  const request = fetchImpl || global.fetch
  const clock = now || Date.now

  function prune() {
    const time = clock()
    for (const [id, entry] of pending) {
      if (time - entry.at > RESULT_TTL_MS) pending.delete(id)
    }
  }

  async function search({ baseUrl, apiKey, query }) {
    const text = String(query || '').trim()
    if (!text || text.length > 200) {
      throw appError('unknown', 'Type a movie or series name to search.')
    }
    const key = String(apiKey || '').trim()
    if (!key) {
      throw appError('unknown', 'Add the Prowlarr API key in Settings on this PC.')
    }
    const base = normalizeBase(baseUrl || 'http://127.0.0.1:9696')
    const url = new URL(`${base.pathname}/api/v1/search`.replace(/\/{2,}/g, '/'), base.origin)
    if (!url.pathname.startsWith('/')) url.pathname = `/${url.pathname}`
    url.pathname = url.pathname.replace(/\/{2,}/g, '/')
    url.searchParams.set('query', text)
    url.searchParams.set('type', 'search')
    let response
    try {
      response = await request(url, {
        headers: { 'X-Api-Key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
      })
    } catch {
      throw appError('unknown', 'Prowlarr did not answer. Check that it is running on this PC.')
    }
    if (response.status === 401 || response.status === 403) {
      throw appError('unknown', 'Prowlarr refused the API key.')
    }
    if (!response.ok) {
      throw appError('unknown', 'Prowlarr could not search right now.')
    }
    const payload = await response.json()
    const hits = Array.isArray(payload) ? payload : []
    prune()
    const results = []
    const ranked = hits
      .map((hit) => ({ hit, link: chooseLink(hit) }))
      .filter((item) => item.link)
      .sort((a, b) => (Number(b.hit.seeders) || 0) - (Number(a.hit.seeders) || 0))
      .slice(0, 20)
    for (const item of ranked) {
      const id = crypto.randomBytes(9).toString('base64url')
      pending.set(id, { at: clock(), link: item.link, base: base.origin })
      results.push(presentHit(item.hit, id))
    }
    return { results }
  }

  async function resolve(id) {
    prune()
    const entry = pending.get(String(id || ''))
    if (!entry) throw appError('unknown', 'That search result expired. Search again.')
    if (entry.link.kind === 'magnet') return { input: entry.link.value, tempFile: '' }
    const file = await downloadTorrent(entry.link.value, entry.base, request)
    return { input: file, tempFile: file }
  }

  return { search, resolve }
}

async function downloadTorrent(downloadUrl, allowedOrigin, fetchImpl) {
  const request = fetchImpl || global.fetch
  let current
  try {
    current = new URL(downloadUrl)
  } catch {
    throw appError('unknown', 'Prowlarr returned a link Lumen will not open.')
  }
  assertFetchable(current, allowedOrigin)
  for (let hop = 0; hop < 4; hop += 1) {
    let response
    try {
      response = await request(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(20000),
      })
    } catch {
      throw appError('unknown', 'Could not download that torrent file from Prowlarr.')
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      if (!location) throw appError('unknown', 'Prowlarr returned a broken download link.')
      current = new URL(location, current)
      assertFetchable(current, allowedOrigin)
      continue
    }
    if (!response.ok) throw appError('unknown', 'Prowlarr could not download that torrent file.')
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length < 10 || bytes.length > MAX_TORRENT_BYTES || bytes[0] !== 0x64) {
      throw appError('unknown', 'Prowlarr did not return a torrent file for that result.')
    }
    const file = path.join(os.tmpdir(), `lumen-search-${crypto.randomBytes(6).toString('hex')}.torrent`)
    fs.writeFileSync(file, bytes)
    return file
  }
  throw appError('unknown', 'Prowlarr returned too many redirects.')
}

module.exports = {
  chooseLink,
  createProwlarrSearch,
  downloadTorrent,
  isPrivateHost,
  normalizeBase,
  presentHit,
  safeMessage,
}
