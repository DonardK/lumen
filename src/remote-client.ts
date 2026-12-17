import type {
  AddTorrentResult,
  DesktopApi,
  LibraryEntry,
  ProgressPayload,
  SearchResult,
  SelectFileResult,
  Settings,
  PlaybackClock,
  SubtitlePayload,
  TorrentStats,
} from '@/types'

type ErrorPayload = { infoHash: string; error: { code: string; message: string } }

function tokenFromPage() {
  return new URLSearchParams(window.location.search).get('k') || ''
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const token = tokenFromPage()
  if (token) headers['x-lumen-token'] = token
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return response.json() as Promise<T>
}

export function installRemoteApi() {
  if (window.api) return
  const stats = new Set<(stats: TorrentStats) => void>()
  const errors = new Set<(payload: ErrorPayload) => void>()
  const library = new Set<(payload: { infoHash: string; entry: LibraryEntry }) => void>()
  const subtitles = new Set<(payload: SubtitlePayload) => void>()
  const clocks = new Set<(payload: PlaybackClock) => void>()
  let source: EventSource | null = null

  function listen() {
    if (source) return
    const token = tokenFromPage()
    source = new EventSource(`/api/events${token ? `?k=${encodeURIComponent(token)}` : ''}`)
    source.addEventListener('torrent:stats', (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as TorrentStats
      for (const listener of stats) listener(payload)
    })
    source.addEventListener('torrent:error', (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as ErrorPayload
      for (const listener of errors) listener(payload)
    })
    source.addEventListener('library:updated', (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as {
        infoHash: string
        entry: LibraryEntry
      }
      for (const listener of library) listener(payload)
    })
    source.addEventListener('subtitles:ready', (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as SubtitlePayload
      for (const listener of subtitles) listener(payload)
    })
    source.addEventListener('playback:clock', (event) => {
      const payload = JSON.parse((event as MessageEvent).data) as PlaybackClock
      for (const listener of clocks) listener(payload)
    })
  }

  const api: DesktopApi = {
    addTorrent(input) {
      return request<AddTorrentResult>('/api/torrent', { input })
    },
    searchReleases(query) {
      return request<SearchResult>('/api/search', { query })
    },
    openSearchResult(id) {
      return request<AddTorrentResult>('/api/search/open', { id })
    },
    selectFile(infoHash, fileIndex) {
      return request<SelectFileResult>('/api/select', { infoHash, fileIndex })
    },
    async removeTorrent(infoHash) {
      return request('/api/remove', { infoHash })
    },
    pickTorrentFile() {
      return Promise.resolve({ ok: false, cancelled: true })
    },
    getPathForFile() {
      return ''
    },
    pickCacheDir() {
      return Promise.resolve({ ok: false, cancelled: true })
    },
    getLibrary() {
      return request<Record<string, LibraryEntry>>('/api/library')
    },
    upsertLibrary(entry) {
      return request('/api/library', entry)
    },
    removeLibraryEntry(infoHash) {
      return request('/api/library/remove', { infoHash })
    },
    getWatchlist() {
      return request<string[]>('/api/watchlist')
    },
    toggleWatchlist(infoHash) {
      return request<string[]>('/api/watchlist', { infoHash })
    },
    getSettings() {
      return request<Settings>('/api/settings')
    },
    getPhoneLinks() {
      return request<string[]>('/api/phone-links')
    },
    updateSettings(partial) {
      return request<Settings>('/api/settings', partial)
    },
    async saveProgress(payload: ProgressPayload) {
      await request('/api/progress', payload)
    },
    flushProgress(payload) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      const token = tokenFromPage()
      if (token) headers['x-lumen-token'] = token
      void fetch('/api/progress', {
        method: 'POST',
        headers,
        credentials: 'same-origin',
        keepalive: true,
        body: JSON.stringify(payload),
      })
    },
    onStats(listener) {
      listen()
      stats.add(listener)
      return () => stats.delete(listener)
    },
    onTorrentError(listener) {
      listen()
      errors.add(listener)
      return () => errors.delete(listener)
    },
    onLibraryUpdated(listener) {
      listen()
      library.add(listener)
      return () => library.delete(listener)
    },
    onSubtitles(listener) {
      listen()
      subtitles.add(listener)
      return () => subtitles.delete(listener)
    },
    onPlaybackClock(listener) {
      listen()
      clocks.add(listener)
      return () => clocks.delete(listener)
    },
  }
  window.api = api
}
