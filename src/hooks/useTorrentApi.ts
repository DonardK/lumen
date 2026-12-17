import { useCallback, useEffect, useState } from 'react'
import type {
  ApiError,
  LibraryEntry,
  PlaybackClock,
  ProgressPayload,
  Settings,
  SubtitlePayload,
  TorrentStats,
} from '@/types'

const EMPTY_SETTINGS: Settings = {
  cacheDir: '',
  keepCacheOnClose: true,
  tmdbApiKey: '',
  opensubtitlesApiKey: '',
  prowlarrUrl: '',
  prowlarrApiKey: '',
}

export function useTorrentApi() {
  const [library, setLibrary] = useState<Record<string, LibraryEntry>>({})
  const [watchlist, setWatchlist] = useState<string[]>([])
  const [settings, setSettings] = useState<Settings>(EMPTY_SETTINGS)
  const [statsByHash, setStatsByHash] = useState<Record<string, TorrentStats>>({})
  const [lastError, setLastError] = useState<{ infoHash: string; error: ApiError } | null>(
    null,
  )
  const [subtitle, setSubtitle] = useState<SubtitlePayload | null>(null)
  const [mediaClock, setMediaClock] = useState<PlaybackClock | null>(null)
  useEffect(() => {
    const api = window.api
    if (!api) return
    let cancelled = false
    void Promise.all([api.getLibrary(), api.getWatchlist(), api.getSettings()]).then(
      ([nextLibrary, nextWatchlist, nextSettings]) => {
        if (cancelled) return
        setLibrary((prev) => ({ ...nextLibrary, ...prev }))
        setWatchlist(nextWatchlist)
        setSettings(nextSettings)
      },
    )
    const offStats = api.onStats((stats) => {
      setStatsByHash((prev) => ({ ...prev, [stats.infoHash]: stats }))
    })
    const offError = api.onTorrentError((payload) => setLastError(payload))
    const offUpdated = api.onLibraryUpdated(({ infoHash, entry }) => {
      setLibrary((prev) => ({ ...prev, [infoHash]: entry }))
    })
    const offSubtitles = api.onSubtitles((payload) => setSubtitle(payload))
    const offClock = api.onPlaybackClock
      ? api.onPlaybackClock((payload) => setMediaClock(payload))
      : () => {}
    return () => {
      cancelled = true
      offStats()
      offError()
      offUpdated()
      offSubtitles()
      offClock()
    }
  }, [])

  const rememberEntry = useCallback((infoHash: string, entry: LibraryEntry) => {
    setLibrary((prev) => ({ ...prev, [infoHash]: entry }))
  }, [])

  const searchReleases = useCallback(async (query: string) => {
    const api = window.api
    if (!api) {
      return {
        ok: false as const,
        error: { code: 'unknown', message: 'Search runs in the Lumen window.' },
      }
    }
    return api.searchReleases(query)
  }, [])

  const openSearchResult = useCallback(async (id: string) => {
    const api = window.api
    if (!api) {
      return {
        ok: false as const,
        error: { code: 'unknown', message: 'Search runs in the Lumen window.' },
      }
    }
    const result = await api.openSearchResult(id)
    if (result.ok) rememberEntry(result.infoHash, result.entry)
    return result
  }, [rememberEntry])

  const addTorrent = useCallback(
    async (input: string) => {
      const api = window.api
      if (!api) {
        return {
          ok: false as const,
          error: {
            code: 'unknown',
            message: 'Playback runs in the Lumen desktop window.',
          },
        }
      }
      const result = await api.addTorrent(input)
      if (result.ok) rememberEntry(result.infoHash, result.entry)
      return result
    },
    [rememberEntry],
  )

  const selectFile = useCallback(async (infoHash: string, fileIndex: number) => {
    const api = window.api
    if (!api) {
      return {
        ok: false as const,
        error: { code: 'unknown', message: 'Playback runs in the Lumen desktop window.' },
      }
    }
    return api.selectFile(infoHash, fileIndex)
  }, [])

  const removeTorrent = useCallback(async (infoHash: string) => {
    if (!window.api) return
    await window.api.removeTorrent(infoHash)
    setStatsByHash((prev) => {
      const next = { ...prev }
      delete next[infoHash]
      return next
    })
  }, [])

  const removeLibraryEntry = useCallback(async (infoHash: string) => {
    if (!window.api) return
    await window.api.removeLibraryEntry(infoHash)
    setLibrary((prev) => {
      const next = { ...prev }
      delete next[infoHash]
      return next
    })
    setWatchlist((prev) => prev.filter((id) => id !== infoHash))
  }, [])

  const toggleWatchlist = useCallback(async (infoHash: string) => {
    if (!window.api) {
      setWatchlist((prev) =>
        prev.includes(infoHash) ? prev.filter((id) => id !== infoHash) : [...prev, infoHash],
      )
      return
    }
    const next = await window.api.toggleWatchlist(infoHash)
    setWatchlist(next)
  }, [])

  const updateSettings = useCallback(async (partial: Partial<Settings>) => {
    if (!window.api) return
    const next = await window.api.updateSettings(partial)
    setSettings(next)
  }, [])

  const saveProgress = useCallback(async (payload: ProgressPayload) => {
    if (!window.api || !payload.infoHash) return
    await window.api.saveProgress(payload)
    setLibrary((prev) => {
      const entry = prev[payload.infoHash]
      if (!entry) return prev
      const key = String(payload.fileIndex)
      const map = { ...(entry.episodeProgress || {}) }
      const previous = map[key]
      map[key] = {
        progressSeconds: payload.currentTime,
        durationSeconds: payload.duration || previous?.durationSeconds || 0,
      }
      return {
        ...prev,
        [payload.infoHash]: {
          ...entry,
          fileIndex: payload.fileIndex,
          progressSeconds: payload.currentTime,
          durationSeconds: payload.duration || entry.durationSeconds,
          lastWatchedAt: new Date().toISOString(),
          season: payload.season || entry.season,
          episode: payload.episode || entry.episode,
          episodeProgress: map,
        },
      }
    })
  }, [])

  const flushProgress = useCallback((payload: ProgressPayload) => {
    if (!window.api || !payload.infoHash) return
    window.api.flushProgress(payload)
  }, [])

  const pickTorrentFile = useCallback(async () => {
    if (!window.api) return { ok: false as const, cancelled: true }
    return window.api.pickTorrentFile()
  }, [])

  const pickCacheDir = useCallback(async () => {
    if (!window.api) return { ok: false as const, cancelled: true }
    return window.api.pickCacheDir()
  }, [])

  const getPathForFile = useCallback((file: File) => {
    return window.api?.getPathForFile(file) || ''
  }, [])

  const getPhoneLinks = useCallback(async () => {
    if (!window.api?.getPhoneLinks) return []
    const links = await window.api.getPhoneLinks()
    return Array.isArray(links) ? links : []
  }, [])

  const clearError = useCallback(() => setLastError(null), [])
  const clearSubtitle = useCallback(() => setSubtitle(null), [])

  return {
    library,
    watchlist,
    settings,
    statsByHash,
    lastError,
    subtitle,
    mediaClock,
    clearError,
    clearSubtitle,
    addTorrent,
    searchReleases,
    openSearchResult,
    selectFile,
    removeTorrent,
    removeLibraryEntry,
    toggleWatchlist,
    updateSettings,
    saveProgress,
    flushProgress,
    pickTorrentFile,
    pickCacheDir,
    getPhoneLinks,
    getPathForFile,
  }
}
