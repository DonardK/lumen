import { useEffect, useMemo, useRef, useState } from 'react'
import { useTorrentApi } from '@/hooks/useTorrentApi'
import { isEpisodeList, nextEpisode, previousEpisode } from '@/lib/episodes'
import { toFilm, type Film } from '@/lib/films'
import { formatRuntime } from '@/lib/format'
import type { AddTorrentResult, ApiError, LibraryEntry, PlaybackMode, SearchHit, TorrentFileInfo } from '@/types'
import { AmbientBackdrop } from './ambient-backdrop'
import { type LibraryFilter, matchesFilter } from './library-nav'
import { MediaGrid } from './media-grid'
import { MobileNav } from './mobile-nav'
import { NowPlayingDetails } from './now-playing-details'
import { SearchResults } from './search-results'
import { SettingsPanel } from './settings-panel'
import { Sidebar } from './sidebar'
import { TopBar } from './top-bar'
import { VideoPlayer, type PlayerPhase } from './video-player'

const EMPTY_FILM: Film = {
  id: 'idle',
  title: 'Paste a magnet to play',
  year: 0,
  director: '',
  genre: '',
  tags: [],
  durationSeconds: 0,
  synopsis: '',
  poster: '',
  magnetURI: '',
  progressSeconds: 0,
  fileIndex: 0,
  lastWatchedAt: '',
  kind: 'movie',
  season: 0,
  episode: 0,
}

function isPlaybackLink(value: string) {
  const text = value.trim()
  return /^magnet:/i.test(text) || /^https?:\/\//i.test(text)
}

function trustedDuration(duration: number | null | undefined) {
  return duration && duration >= 60 ? duration : 0
}

function resumeSeconds(entry: LibraryEntry | undefined, fileIndex: number) {
  if (!entry) return 0
  const saved = entry.episodeProgress?.[String(fileIndex)]
  const progress = saved
    ? saved.progressSeconds
    : entry.fileIndex === fileIndex
      ? entry.progressSeconds || 0
      : 0
  const duration =
    saved?.durationSeconds || (entry.fileIndex === fileIndex ? entry.durationSeconds : 0)
  if (duration >= 60 && progress >= duration - 20) return 0
  return Math.max(0, progress || 0)
}

type Session = {
  infoHash: string
  fileIndex: number
  mode: PlaybackMode
  streamUrl: string
  duration: number | null
  resumeAt: number
}

export function StreamingApp() {
  const api = useTorrentApi()
  const {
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
    getPathForFile,
    clearError,
    clearSubtitle,
    subtitle,
    mediaClock,
    getPhoneLinks,
  } = api
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [shouldAutoPlay, setShouldAutoPlay] = useState(false)
  const [filter, setFilter] = useState<LibraryFilter>('all')
  const [magnet, setMagnet] = useState('')
  const [phase, setPhase] = useState<PlayerPhase>('idle')
  const [session, setSession] = useState<Session | null>(null)
  const [episodeFiles, setEpisodeFiles] = useState<TorrentFileInfo[] | null>(null)
  const [pickingEpisode, setPickingEpisode] = useState(false)
  const [pendingHash, setPendingHash] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [phoneLinks, setPhoneLinks] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null)
  const [searchMessage, setSearchMessage] = useState('')
  const requestRef = useRef(0)
  const pickedInitial = useRef(false)
  const playbackRef = useRef({
    infoHash: '',
    fileIndex: 0,
    currentTime: 0,
    duration: 0,
    season: null as number | null,
    episode: null as number | null,
  })
  const episodeFilesRef = useRef<TorrentFileInfo[] | null>(null)
  const endedAdvance = useRef(false)
  const beginRef = useRef<
    (input: string, preferredFileIndex?: number, resumed?: boolean) => Promise<void>
  >(async () => {})

  const watchlist = useMemo(() => new Set(api.watchlist), [api.watchlist])
  const films = useMemo(
    () =>
      Object.entries(api.library)
        .map(([infoHash, entry]) => toFilm(infoHash, entry))
        .sort((a, b) => b.lastWatchedAt.localeCompare(a.lastWatchedAt)),
    [api.library],
  )
  const visibleFilms = useMemo(
    () => films.filter((film) => matchesFilter(film, filter, watchlist)),
    [films, filter, watchlist],
  )
  // Started but not finished, most recent first (films is already in that order).
  const continueFilms = useMemo(
    () =>
      films
        .filter(
          (film) =>
            film.progressSeconds > 5 &&
            (film.durationSeconds < 60 || film.progressSeconds < film.durationSeconds - 20),
        )
        .slice(0, 10),
    [films],
  )
  const current = films.find((film) => film.id === currentId) ?? null
  const currentIndex = current ? films.findIndex((film) => film.id === current.id) : -1
  const upNext = films.length > 1 && currentIndex >= 0
    ? films[(currentIndex + 1) % films.length]
    : null
  const shown = current ?? EMPTY_FILM
  const activeStats = session ? api.statsByHash[session.infoHash] : undefined
  const downloadCount = Object.values(api.statsByHash).filter(
    (stats) => !stats.paused && stats.progress < 0.999,
  ).length
  const busy = phase === 'discovering' || phase === 'preparing'

  useEffect(() => {
    if (!settingsOpen) return
    void getPhoneLinks().then(setPhoneLinks)
  }, [settingsOpen, getPhoneLinks])

  useEffect(() => {
    if (pickedInitial.current || films.length === 0) return
    pickedInitial.current = true
    setCurrentId(films[0].id)
  }, [films])

  useEffect(() => {
    if (!api.lastError) return
    const relevant =
      api.lastError.infoHash === pendingHash || api.lastError.infoHash === session?.infoHash
    if (pendingHash && !relevant) return
    setError(api.lastError.error)
    if (api.lastError.error.code === 'no-peers' || api.lastError.error.code === 'ffmpeg') {
      setPhase('idle')
    }
  }, [api.lastError, pendingHash, session?.infoHash])

  useEffect(() => {
    if (error?.code !== 'no-peers' || !currentId) return
    const stats = api.statsByHash[currentId]
    if (stats && (stats.numPeers > 0 || stats.downloaded > 0)) setError(null)
  }, [api.statsByHash, currentId, error])

  useEffect(() => {
    endedAdvance.current = false
  }, [session?.infoHash, session?.fileIndex])

  useEffect(() => {
    if (!session) return
    playbackRef.current = {
      ...playbackRef.current,
      infoHash: session.infoHash,
      fileIndex: session.fileIndex,
      duration: session.duration || playbackRef.current.duration,
    }
  }, [session])

  useEffect(() => {
    const flush = () => {
      const snap = playbackRef.current
      if (!snap.infoHash) return
      flushProgress(snap)
    }
    const id = window.setInterval(() => {
      const snap = playbackRef.current
      if (!snap.infoHash) return
      void saveProgress(snap)
    }, 5000)
    window.addEventListener('beforeunload', flush)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [flushProgress, saveProgress, session?.infoHash, session?.fileIndex])

  useEffect(() => {
    function onDragOver(event: DragEvent) {
      if (![...(event.dataTransfer?.items || [])].some((item) => item.kind === 'file')) return
      event.preventDefault()
      setDragging(true)
    }
    function onDragLeave() {
      setDragging(false)
    }
    async function onDrop(event: DragEvent) {
      event.preventDefault()
      setDragging(false)
      const file = event.dataTransfer?.files?.[0]
      if (!file) return
      if (!file.name.toLowerCase().endsWith('.torrent')) {
        setError({
          code: 'invalid-magnet',
          message: 'Drop a .torrent file, or paste a magnet link.',
        })
        return
      }
      const filePath = getPathForFile(file)
      if (!filePath) {
        setError({
          code: 'unknown',
          message: 'Open torrent files from the Lumen desktop window.',
        })
        return
      }
      await beginRef.current(filePath)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [getPathForFile])

  function preparePlayback() {
    const previous = playbackRef.current
    if (previous.infoHash) void saveProgress(previous)
    setError(null)
    clearError()
    setSession(null)
    setPhase('discovering')
    setEpisodeFiles(null)
    setPickingEpisode(false)
    episodeFilesRef.current = null
    playbackRef.current = {
      infoHash: '',
      fileIndex: 0,
      currentTime: 0,
      duration: 0,
      season: null,
      episode: null,
    }
  }

  async function finishAdded(
    added: AddTorrentResult,
    requestId: number,
    preferredFileIndex?: number,
    resumed = false,
  ) {
    if (requestId !== requestRef.current) return
    if (!added.ok) {
      setPhase('idle')
      setError(added.error)
      return
    }
    setPendingHash(added.infoHash)
    setCurrentId(added.infoHash)
    setMagnet('')
    setSearchHits(null)
    setSearchMessage('')
    episodeFilesRef.current = added.files
    setEpisodeFiles(added.files.length > 1 ? added.files : null)
    const continueWatching = (resumed || added.resumed) && (added.entry.progressSeconds || 0) > 5
    const fileIndex =
      preferredFileIndex ?? (continueWatching ? added.entry.fileIndex : undefined)
    if (added.files.length > 1 && fileIndex == null) {
      setPickingEpisode(true)
      setPhase('selecting')
      return
    }
    setPickingEpisode(false)
    await playFile(
      added.infoHash,
      fileIndex ?? added.suggestedFileIndex,
      requestId,
      resumeSeconds(added.entry, fileIndex ?? added.suggestedFileIndex),
    )
  }

  async function begin(input: string, preferredFileIndex?: number, resumed = false) {
    const id = ++requestRef.current
    preparePlayback()
    const added = await addTorrent(input.trim())
    await finishAdded(added, id, preferredFileIndex, resumed)
  }

  async function runSearch(query: string) {
    setSearchMessage('Searching Prowlarr…')
    setSearchHits([])
    const found = await searchReleases(query.trim())
    if (!found.ok) {
      setSearchHits([])
      setSearchMessage(found.error.message)
      return
    }
    setSearchHits(found.results)
    setSearchMessage(
      found.results.length
        ? 'Pick a release. Lumen only plays the video files inside it.'
        : 'No torrent links for that search.',
    )
  }

  async function openHit(id: string) {
    const requestId = ++requestRef.current
    setSearchHits(null)
    setSearchMessage('')
    preparePlayback()
    const added = await openSearchResult(id)
    await finishAdded(added, requestId)
  }

  beginRef.current = begin

  async function playFile(
    infoHash: string,
    fileIndex: number,
    requestId = requestRef.current,
    resumeAt = 0,
  ) {
    const snap = playbackRef.current
    if (snap.infoHash && (snap.infoHash !== infoHash || snap.fileIndex !== fileIndex)) {
      void saveProgress(snap)
    }
    setPickingEpisode(false)
    clearSubtitle()
    setPhase('preparing')
    const selected = await selectFile(infoHash, fileIndex)
    if (requestId !== requestRef.current) return
    if (!selected.ok) {
      setPhase('idle')
      setError(selected.error)
      return
    }
    const file = episodeFilesRef.current?.find((item) => item.index === fileIndex)
    const duration = trustedDuration(selected.duration)
    playbackRef.current = {
      infoHash,
      fileIndex,
      currentTime: resumeAt,
      duration,
      season: file?.season ?? null,
      episode: file?.episode ?? null,
    }
    setSession({
      infoHash,
      fileIndex,
      mode: selected.mode,
      streamUrl: selected.streamUrl,
      duration: duration || null,
      resumeAt,
    })
    setPhase(selected.delivery === 'transcode' ? 'optimizing' : 'buffering')
    void saveProgress({
      infoHash,
      fileIndex,
      currentTime: resumeAt,
      duration,
      season: file?.season,
      episode: file?.episode,
    })
  }

  function playSaved(film: Film) {
    setCurrentId(film.id)
    setShouldAutoPlay(true)
    const continueWatching = film.progressSeconds > 5
    void begin(
      film.magnetURI,
      continueWatching ? film.fileIndex : undefined,
      continueWatching,
    )
  }

  async function removeCurrent() {
    if (!current) return
    const infoHash = current.id
    requestRef.current += 1
    setSession(null)
    setPhase('idle')
    setCurrentId(null)
    await api.removeLibraryEntry(infoHash)
    await api.removeTorrent(infoHash)
  }

  const playingFile =
    session && episodeFiles?.find((file) => file.index === session.fileIndex)
  const playerFilm: Film = {
    ...shown,
    durationSeconds: session?.duration || shown.durationSeconds,
    progressSeconds: shown.progressSeconds,
    kind: playingFile?.episode ? 'series' : shown.kind,
    season: playingFile?.season || shown.season,
    episode: playingFile?.episode || shown.episode,
  }
  const episodeIndex = session?.fileIndex ?? current?.fileIndex ?? -1
  const seriesPlayback = current?.kind === 'series' || Boolean(playingFile?.episode)
  const previousFile = seriesPlayback ? previousEpisode(episodeFiles, episodeIndex) : null
  const nextFile = seriesPlayback ? nextEpisode(episodeFiles, episodeIndex) : null

  function openEpisode(file: TorrentFileInfo | null) {
    const hash = session?.infoHash || pendingHash || current?.id
    if (!hash || !file) return
    const requestId = ++requestRef.current
    setShouldAutoPlay(true)
    void playFile(hash, file.index, requestId, resumeSeconds(api.library[hash], file.index))
  }

  const following = nextFile
    ? {
        title: nextFile.label || `Episode ${nextFile.episode}`,
        subtitle: 'Next episode',
        poster: shown.poster,
        play: () => openEpisode(nextFile),
      }
    : upNext && current && upNext.id !== current.id
      ? {
          title: upNext.title,
          subtitle: [
            upNext.kind === 'series'
              ? upNext.season
                ? `Season ${upNext.season}`
                : 'Series'
              : upNext.genre || 'Movie',
            upNext.durationSeconds >= 60 ? formatRuntime(upNext.durationSeconds) : '',
          ]
            .filter(Boolean)
            .join(' · '),
          poster: upNext.poster,
          play: () => playSaved(upNext),
        }
      : null

  return (
    <div className="relative isolate flex min-h-dvh">
      <AmbientBackdrop film={shown} />
      {dragging && (
        <div className="pointer-events-none fixed inset-4 z-40 flex items-center justify-center rounded-3xl border border-dashed border-primary bg-background/70">
          <p className="font-medium">Drop a .torrent file to play it</p>
        </div>
      )}

      <Sidebar
        filter={filter}
        onFilterChange={setFilter}
        watchlistCount={watchlist.size}
        downloadCount={downloadCount}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="flex min-w-0 flex-1 flex-col gap-6 p-3 pb-28 sm:p-5 sm:pb-28 lg:py-3 lg:pr-4 lg:pb-10 lg:pl-1">
        <TopBar
          value={magnet}
          onValueChange={setMagnet}
          onSubmit={(value) => {
            if (!isPlaybackLink(value)) {
              void runSearch(value)
              return
            }
            setSearchHits(null)
            setSearchMessage('')
            setShouldAutoPlay(true)
            void begin(value)
          }}
          onPickFile={() => {
            void api.pickTorrentFile().then((picked) => {
              if (!picked.ok || !('path' in picked) || !picked.path) return
              setShouldAutoPlay(true)
              void begin(picked.path)
            })
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          busy={busy}
        />

        {searchHits && (
          <SearchResults
            hits={searchHits}
            message={searchMessage}
            onPick={(id) => {
              setShouldAutoPlay(true)
              void openHit(id)
            }}
            onClose={() => {
              setSearchHits(null)
              setSearchMessage('')
            }}
          />
        )}

        <main className="flex flex-col gap-10">
          <section
            aria-label={`Now playing: ${shown.title}`}
            className="flex scroll-mt-4 flex-col gap-4"
          >
            <VideoPlayer
              key={shown.id}
              film={playerFilm}
              autoPlay={shouldAutoPlay}
              onEnded={() => {
                if (nextFile) {
                  if (endedAdvance.current) return
                  endedAdvance.current = true
                  openEpisode(nextFile)
                }
                // Movies and the last episode stop here. Other titles start only on request.
              }}
              onPreviousEpisode={previousFile ? () => openEpisode(previousFile) : undefined}
              onNextEpisode={nextFile ? () => openEpisode(nextFile) : undefined}
              onOpenEpisodes={
                episodeFiles && episodeFiles.length > 1
                  ? () => setPickingEpisode(true)
                  : undefined
              }
              streamUrl={session?.infoHash === shown.id ? session.streamUrl : ''}
              mode={session?.infoHash === shown.id ? session.mode : null}
              phase={phase}
              error={error}
              torrentProgress={activeStats?.progress ?? 0}
              fileChoices={pickingEpisode ? episodeFiles : null}
              choiceTitle={isEpisodeList(episodeFiles) ? 'Choose an episode' : 'Choose a file'}
              activeFileIndex={session?.fileIndex}
              fileProgress={api.library[pendingHash || session?.infoHash || '']?.episodeProgress}
              onDismissChoices={session ? () => setPickingEpisode(false) : undefined}
              onSelectFile={(index) => {
                const hash = pendingHash || session?.infoHash
                if (!hash) return
                const requestId = ++requestRef.current
                setShouldAutoPlay(true)
                void playFile(
                  hash,
                  index,
                  requestId,
                  resumeSeconds(api.library[hash], index),
                )
              }}
              onRequestPlay={() => {
                if (!current?.magnetURI) {
                  setError({
                    code: 'invalid-magnet',
                    message: 'Paste a magnet link or .torrent URL to start watching.',
                  })
                  return
                }
                setShouldAutoPlay(true)
                playSaved(current)
              }}
              onProgress={(currentTime, duration) => {
                const trusted = duration >= 60 && duration >= currentTime ? duration : 0
                playbackRef.current = {
                  ...playbackRef.current,
                  infoHash: session?.infoHash || '',
                  fileIndex: session?.fileIndex || 0,
                  currentTime,
                  duration: trusted || playbackRef.current.duration,
                }
              }}
              onCommit={() => {
                const snap = playbackRef.current
                if (snap.infoHash) void api.saveProgress(snap)
              }}
              resumeAt={session?.infoHash === shown.id ? session.resumeAt : shown.progressSeconds}
              knownDuration={
                session?.infoHash === shown.id
                  ? session.duration || shown.durationSeconds
                  : shown.durationSeconds
              }
              stats={activeStats}
              mediaClock={
                mediaClock &&
                session &&
                mediaClock.infoHash.toLowerCase() === session.infoHash.toLowerCase()
                  ? mediaClock
                  : null
              }
              cues={
                subtitle &&
                session &&
                subtitle.infoHash === session.infoHash &&
                subtitle.fileIndex === session.fileIndex
                  ? subtitle.cues
                  : []
              }
              onPlaybackReady={() => {
                if (phase === 'optimizing' || phase === 'buffering' || phase === 'preparing') {
                  setPhase('ready')
                }
              }}
            />
            {current && (
              <NowPlayingDetails
                film={playerFilm.id === current.id ? playerFilm : current}
                upNext={following}
                isInWatchlist={watchlist.has(current.id)}
                onToggleWatchlist={() => void api.toggleWatchlist(current.id)}
                onPlayNext={() => following?.play()}
                onShowEpisodes={
                  episodeFiles && episodeFiles.length > 1 ? () => setPickingEpisode(true) : undefined
                }
                onRemove={() => void removeCurrent()}
              />
            )}
          </section>

          <MediaGrid
            films={visibleFilms}
            continueFilms={continueFilms}
            totalCount={films.length}
            currentId={current?.id || ''}
            filter={filter}
            onFilterChange={setFilter}
            watchlist={watchlist}
            onSelect={(id) => {
              const film = films.find((item) => item.id === id)
              if (film) playSaved(film)
            }}
            onToggleWatchlist={(id) => void api.toggleWatchlist(id)}
          />
        </main>
      </div>

      <MobileNav filter={filter} onFilterChange={setFilter} />

      {settingsOpen && (
        <SettingsPanel
          settings={api.settings}
          phoneLinks={phoneLinks}
          onChange={(partial) => void api.updateSettings(partial)}
          onBrowseCacheDir={async () => {
            const picked = await api.pickCacheDir()
            return picked.ok && 'path' in picked ? picked.path : ''
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  )
}
