import {
  Check,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type Hls from 'hls.js'
import { mediaUrl } from '@/lib/assets'
import { fileChoiceLabel, orderedFiles } from '@/lib/episodes'
import { isHlsPlaybackUrl } from '@/lib/playbackUrl'
import { episodeLine, type Film } from '@/lib/films'
import { cueAt } from '@/lib/vtt'
import { formatBytes, formatSpeed, formatTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import type {
  ApiError,
  EpisodeProgress,
  PlaybackClock,
  PlaybackMode,
  SubtitleCue,
  TorrentFileInfo,
  TorrentStats,
} from '@/types'
import { TrackSlider } from './track-slider'

const PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75]
const IDLE_DELAY_MS = 2600

export type PlayerPhase =
  | 'idle'
  | 'discovering'
  | 'selecting'
  | 'preparing'
  | 'optimizing'
  | 'buffering'
  | 'ready'

const STATUS_COPY: Record<
  Exclude<PlayerPhase, 'idle' | 'selecting' | 'ready'>,
  { title: string; body: string }
> = {
  discovering: {
    title: 'Finding peers',
    body: 'Looking for people who have this torrent. That can take a few seconds.',
  },
  preparing: {
    title: 'Checking the file',
    body: 'Reading the start of the video to see whether it can play directly.',
  },
  buffering: {
    title: 'Waiting for the first bytes',
    body: 'Pieces are on the way. Playback starts as soon as the beginning arrives.',
  },
  optimizing: {
    title: 'Starting playback',
    body: 'This file needs a conversion before it can play. Seeking after it starts only buffers.',
  },
}

const ERROR_TITLE: Record<string, string> = {
  'invalid-magnet': 'Invalid link',
  'no-peers': 'No peers',
  'no-playable-file': 'No playable video',
  ffmpeg: 'Playback optimization failed',
  unknown: 'Couldn’t start playback',
}

type VideoPlayerProps = {
  film: Film
  autoPlay: boolean
  onEnded: () => void
  streamUrl: string
  mode: PlaybackMode | null
  phase: PlayerPhase
  error: ApiError | null
  torrentProgress: number
  fileChoices: TorrentFileInfo[] | null
  choiceTitle?: string
  activeFileIndex?: number | null
  fileProgress?: Record<string, EpisodeProgress>
  onDismissChoices?: () => void
  onSelectFile: (index: number) => void
  onPreviousEpisode?: () => void
  onNextEpisode?: () => void
  onOpenEpisodes?: () => void
  onRequestPlay: () => void
  onProgress: (currentTime: number, duration: number) => void
  onCommit: () => void
  resumeAt: number
  knownDuration: number
  onPlaybackReady: () => void
  stats?: TorrentStats | null
  cues?: SubtitleCue[]
  mediaClock?: PlaybackClock | null
}

function withSeek(streamUrl: string, seconds: number) {
  const url = new URL(streamUrl)
  url.searchParams.set('t', String(Math.max(0, seconds)))
  return url.toString()
}

function coarsePointer() {
  return window.matchMedia('(pointer: coarse)').matches
}

function streamNeedsCors(url: string) {
  if (!url || url.startsWith('blob:') || url.startsWith('data:')) return false
  try {
    return new URL(url, window.location.href).origin !== window.location.origin
  } catch {
    return false
  }
}

function elementDurationOk(next: number, known: number) {
  if (!Number.isFinite(next) || next <= 0) return false
  if (!(known > 0)) return true
  const ratio = next / known
  return ratio >= 0.5 && ratio <= 2
}

function watchState(saved: EpisodeProgress | undefined) {
  if (!saved || !(saved.progressSeconds > 5)) return null
  const { progressSeconds, durationSeconds } = saved
  if (durationSeconds >= 60 && progressSeconds >= durationSeconds - 20) {
    return (
      <span className="flex items-center gap-1 text-primary">
        <Check className="size-3.5" aria-hidden="true" />
        Watched ·{' '}
      </span>
    )
  }
  if (durationSeconds >= 60) return `${Math.round((progressSeconds / durationSeconds) * 100)}% · `
  return null
}

export function VideoPlayer({
  film,
  autoPlay,
  onEnded,
  streamUrl,
  mode,
  phase,
  error,
  torrentProgress,
  fileChoices,
  choiceTitle,
  activeFileIndex,
  fileProgress,
  onDismissChoices,
  onSelectFile,
  onPreviousEpisode,
  onNextEpisode,
  onOpenEpisodes,
  onRequestPlay,
  onProgress,
  onCommit,
  resumeAt,
  knownDuration,
  onPlaybackReady,
  stats,
  cues = [],
  mediaClock = null,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const freezeCanvasRef = useRef<HTMLCanvasElement>(null)
  const hlsRef = useRef<Hls | null>(null)
  const idleTimer = useRef<number | undefined>(undefined)
  const resumeRef = useRef(resumeAt)
  const autoPlayRef = useRef(autoPlay)
  const didResume = useRef(false)
  const onProgressRef = useRef(onProgress)
  const onEndedRef = useRef(onEnded)
  const onPlaybackReadyRef = useRef(onPlaybackReady)
  const endSent = useRef(false)
  const endArmed = useRef(false)
  const offsetRef = useRef(0)
  const seekTargetRef = useRef(0)
  const fragmentReady = useRef(true)
  const fragmentBase = useRef(0)
  const timeAtSeek = useRef(0)
  resumeRef.current = resumeAt
  autoPlayRef.current = autoPlay
  onProgressRef.current = onProgress
  onEndedRef.current = onEnded
  onPlaybackReadyRef.current = onPlaybackReady
  const seenStream = useRef(streamUrl)
  if (seenStream.current !== streamUrl) {
    seenStream.current = streamUrl
    endSent.current = false
    endArmed.current = false
  }

  const [hasStarted, setHasStarted] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isWaiting, setIsWaiting] = useState(false)
  const [mediaTime, setMediaTime] = useState(0)
  const [offset, setOffset] = useState(0)
  const [duration, setDuration] = useState(() =>
    mode === 'transcode' ? (knownDuration > 0 ? knownDuration : 0) : knownDuration || film.durationSeconds,
  )
  const [volume, setVolume] = useState(() => {
    const stored = Number(window.localStorage.getItem('lumen:volume'))
    return Number.isFinite(stored) && stored > 0 ? Math.min(1, stored) : 0.8
  })
  const [isMuted, setIsMuted] = useState(() => window.localStorage.getItem('lumen:muted') === '1')
  const [rateIndex, setRateIndex] = useState(0)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isIdle, setIsIdle] = useState(false)
  const [canPip, setCanPip] = useState(false)
  const [subtitlesOn, setSubtitlesOn] = useState(
    () => window.localStorage.getItem('lumen:subtitles') !== '0',
  )
  const [subtitleDelay, setSubtitleDelay] = useState(0)
  const [subtitleSize, setSubtitleSize] = useState(() => {
    const stored = window.localStorage.getItem('lumen:subsize')
    return stored === 's' || stored === 'l' ? stored : 'm'
  })
  const [subtitleMenu, setSubtitleMenu] = useState(false)
  const [seekSlow, setSeekSlow] = useState(false)
  const [seekId, setSeekId] = useState(0)
  const [mediaError, setMediaError] = useState('')
  const [ended, setEnded] = useState(false)
  const [subsArmed, setSubsArmed] = useState(true)
  const [hasFreezeFrame, setHasFreezeFrame] = useState(false)

  offsetRef.current = offset
  // Desktop fMP4 keeps the movie's timestamps, so currentTime is movie time.
  // Phone HLS restarts at zero and still needs the offset.
  const absoluteClock = mode === 'transcode' && !isHlsPlaybackUrl(streamUrl)
  const displayTime = mode === 'transcode' ? offset + mediaTime : mediaTime
  const playbackDuration = mode === 'transcode' ? (knownDuration > 0 ? knownDuration : 0) : duration
  const buffered =
    playbackDuration > 0
      ? Math.min(playbackDuration, Math.max(0, torrentProgress) * playbackDuration)
      : 0

  const streamUrlRef = useRef(streamUrl)
  useEffect(() => {
    const streamChanged = streamUrlRef.current !== streamUrl
    streamUrlRef.current = streamUrl
    if (streamChanged || mode === 'transcode') {
      setDuration(knownDuration > 0 ? knownDuration : 0)
      return
    }
    setDuration((current) => (elementDurationOk(current, knownDuration) ? current : knownDuration))
  }, [knownDuration, mode, streamUrl])

  useEffect(() => {
    if (!isWaiting || !hasStarted) {
      setSeekSlow(false)
      return
    }
    const id = window.setTimeout(() => setSeekSlow(true), 8000)
    return () => window.clearTimeout(id)
  }, [isWaiting, hasStarted, seekId])

  useEffect(() => {
    const reported =
      playbackDuration > 0 && playbackDuration >= displayTime ? playbackDuration : 0
    onProgressRef.current(displayTime, reported)
  }, [displayTime, playbackDuration])

  useEffect(() => {
    if (!onNextEpisode) return
    if (!endArmed.current) {
      const start = mode === 'transcode' ? offset : 0
      if (displayTime <= start + 1) endArmed.current = true
      return
    }
    if (endSent.current) return
    if (!(playbackDuration >= 60) || displayTime < playbackDuration - 2) return
    endSent.current = true
    setEnded(true)
    onEndedRef.current()
  }, [displayTime, playbackDuration, offset, mode, onNextEpisode])

  useEffect(() => {
    if (mode !== 'transcode' || !mediaClock || absoluteClock) return
    if (activeFileIndex != null && Number(mediaClock.fileIndex) !== Number(activeFileIndex)) return
    // The ffmpeg report can arrive before React stores the seek. Compare it
    // to the target recorded in the seek itself, not to rendered state.
    if (Math.abs(seekTargetRef.current - mediaClock.requested) > 0.35) return
    setOffset(mediaClock.actualStart)
    setSubsArmed(true)
  }, [mediaClock, mode, activeFileIndex, seekId, absoluteClock])

  useEffect(() => {
    if (subsArmed || mode !== 'transcode') return
    const id = window.setTimeout(() => setSubsArmed(true), 1500)
    return () => window.clearTimeout(id)
  }, [subsArmed, mode, seekId, streamUrl])

  useEffect(() => {
    setCanPip(
      typeof document !== 'undefined' && !!document.pictureInPictureEnabled,
    )
    const onFullscreenChange = () =>
      setIsFullscreen(document.fullscreenElement === containerRef.current)
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      window.clearTimeout(idleTimer.current)
    }
  }, [])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !streamUrl) return
    let cancelled = false
    didResume.current = false
    const startAt = mode === 'transcode' ? resumeRef.current : 0
    seekTargetRef.current = startAt
    setMediaError('')
    setOffset(startAt)
    setMediaTime(0)
    setEnded(false)
    setHasStarted(false)
    releaseFreezeFrame(true)
    fragmentReady.current = mode !== 'transcode'
    fragmentBase.current = 0
    setSubsArmed(mode !== 'transcode' || startAt < 0.25)
    endSent.current = false
    endArmed.current = false
    hlsRef.current?.destroy()
    hlsRef.current = null

    const playIfWanted = () => {
      if (cancelled || !autoPlayRef.current) return
      if (!coarsePointer()) setHasStarted(true)
      video.play().catch(() => {
        if (cancelled) return
        setIsPlaying(false)
        setHasStarted(false)
        onPlaybackReadyRef.current()
      })
    }

    const source = mode === 'transcode' ? withSeek(streamUrl, startAt) : streamUrl
    const nativeHls =
      isHlsPlaybackUrl(source) && video.canPlayType('application/vnd.apple.mpegurl') !== ''
    if (isHlsPlaybackUrl(source) && !nativeHls) {
      void import('hls.js').then(({ default: Hls }) => {
        if (cancelled) return
        if (!Hls.isSupported()) {
          setMediaError('This screen could not play that video stream.')
          return
        }
        const hls = new Hls({
          enableWorker: false,
          manifestLoadingTimeOut: 60000,
          manifestLoadingMaxRetry: 2,
        })
        hlsRef.current = hls
        hls.loadSource(source)
        hls.attachMedia(video)
        hls.on(Hls.Events.MANIFEST_PARSED, playIfWanted)
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || cancelled) return
          setMediaError('This screen could not play that video stream.')
          onPlaybackReadyRef.current()
        })
      }).catch(() => {
        if (cancelled) return
        setMediaError('This screen could not play that video stream.')
        onPlaybackReadyRef.current()
      })
    } else {
      video.src = source
      playIfWanted()
    }

    return () => {
      cancelled = true
      hlsRef.current?.destroy()
      hlsRef.current = null
      video.pause()
      video.removeAttribute('src')
    }
  }, [streamUrl, mode])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.volume = volume
    video.muted = isMuted
    window.localStorage.setItem('lumen:volume', String(volume))
    window.localStorage.setItem('lumen:muted', isMuted ? '1' : '0')
  }, [volume, isMuted])

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = PLAYBACK_RATES[rateIndex]
  }, [rateIndex])

  function adoptElementDuration(next: number) {
    if (mode === 'transcode') return
    if (!elementDurationOk(next, knownDuration)) return
    setDuration(next)
  }

  function wake() {
    setIsIdle(false)
    window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => setIsIdle(true), IDLE_DELAY_MS)
  }

  function togglePlay() {
    const video = videoRef.current
    if (!streamUrl) {
      onRequestPlay()
      return
    }
    if (!video) return
    setHasStarted(true)
    if (video.paused) video.play().catch(() => setIsPlaying(false))
    else {
      video.pause()
      onCommit()
    }
  }

  function releaseFreezeFrame(force = false) {
    const video = videoRef.current
    if (!force && video && video.readyState < 2) return
    freezeCanvasRef.current?.classList.add('hidden')
    setHasFreezeFrame(false)
  }

  function captureFreezeFrame(video: HTMLVideoElement) {
    const canvas = freezeCanvasRef.current
    if (!canvas || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return
    }
    const snapshot = document.createElement('canvas')
    snapshot.width = video.videoWidth
    snapshot.height = video.videoHeight
    try {
      const sample = snapshot.getContext('2d')
      const ctx = canvas.getContext('2d')
      if (!sample || !ctx || typeof sample.drawImage !== 'function') return
      sample.drawImage(video, 0, 0, snapshot.width, snapshot.height)
      canvas.width = snapshot.width
      canvas.height = snapshot.height
      ctx.drawImage(snapshot, 0, 0)
      canvas.classList.remove('hidden')
      setHasFreezeFrame(true)
    } catch {
      // A cross-origin frame cannot be copied. Leave the previous still in place.
    }
  }

  function seekTo(time: number) {
    const limit = playbackDuration > 0 ? playbackDuration : time
    const next = Math.min(Math.max(0, time), limit)
    const video = videoRef.current
    if (!video) return
    captureFreezeFrame(video)
    if (mode === 'transcode' && streamUrl) {
      const nextUrl = withSeek(streamUrl, next)
      timeAtSeek.current = video.currentTime
      seekTargetRef.current = next
      fragmentReady.current = false
      fragmentBase.current = 0
      setSubsArmed(next < 0.25)
      setOffset(next)
      setMediaTime(0)
      setEnded(false)
      setIsWaiting(true)
      setSeekSlow(false)
      setSeekId((current) => current + 1)
      video.playbackRate = PLAYBACK_RATES[rateIndex]
      video.volume = isMuted ? 0 : volume
      video.muted = isMuted
      if (hlsRef.current) hlsRef.current.loadSource(nextUrl)
      else video.src = nextUrl
      void video.play().catch(() => setIsPlaying(false))
      return
    }
    video.currentTime = next
    setMediaTime(video.currentTime)
  }

  function acceptFragmentTime(raw: number) {
    fragmentReady.current = true
    if (absoluteClock) {
      fragmentBase.current = 0
      setOffset(0)
      setSubsArmed(true)
      setMediaTime(raw)
      return
    }
    fragmentBase.current = raw > 1 ? raw : 0
    setMediaTime(Math.max(0, raw - fragmentBase.current))
  }

  function noteMediaTime(video: HTMLVideoElement) {
    const raw = video.currentTime
    if (!Number.isFinite(raw)) return
    if (mode !== 'transcode') {
      setMediaTime(raw)
      return
    }
    if (!fragmentReady.current) {
      // A new src reads 0 until the first fragment lands at its real time.
      if (absoluteClock) {
        if (raw > 0.5 || seekTargetRef.current < 0.25) acceptFragmentTime(raw)
        return
      }
      const previous = timeAtSeek.current
      if (raw < 1 || (previous > 1 && raw + 0.25 < previous)) acceptFragmentTime(raw)
      return
    }
    if (fragmentBase.current > 1 && raw + 0.25 < fragmentBase.current) {
      fragmentBase.current = 0
    }
    setMediaTime(Math.max(0, raw - fragmentBase.current))
  }

  function toggleMute() {
    if (isMuted || volume === 0) {
      setIsMuted(false)
      if (volume === 0) setVolume(0.6)
    } else {
      setIsMuted(true)
    }
  }

  function toggleSubtitles() {
    setSubtitlesOn((current) => {
      const next = !current
      window.localStorage.setItem('lumen:subtitles', next ? '1' : '0')
      return next
    })
  }

  // Positive delay shows each line later. Resets with a new subtitle file.
  useEffect(() => setSubtitleDelay(0), [cues])

  function nudgeSubtitles(step: number) {
    setSubtitleDelay((current) => Math.round((current + step) * 10) / 10)
  }

  function changeSubtitleSize(next: 's' | 'm' | 'l') {
    setSubtitleSize(next)
    window.localStorage.setItem('lumen:subsize', next)
  }

  function toggleFullscreen() {
    const container = containerRef.current
    const video = videoRef.current
    if (!container) return
    if (document.fullscreenElement) {
      void document.exitFullscreen()
      return
    }
    const webkitVideo = video as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
    if (container.requestFullscreen) {
      void container.requestFullscreen().catch(() => webkitVideo?.webkitEnterFullscreen?.())
      return
    }
    webkitVideo?.webkitEnterFullscreen?.()
  }

  async function togglePip() {
    const video = videoRef.current
    if (!video) return
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await video.requestPictureInPicture()
    } catch {
      setCanPip(false)
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const isRange = (event.target as HTMLElement).tagName === 'INPUT'
    switch (event.key) {
      case ' ':
      case 'k':
        event.preventDefault()
        togglePlay()
        break
      case 'm':
        toggleMute()
        break
      case 'f':
        toggleFullscreen()
        break
      case 'c':
        if (isRange || cues.length === 0) return
        event.preventDefault()
        toggleSubtitles()
        break
      case 'g':
        if (isRange || cues.length === 0) return
        event.preventDefault()
        nudgeSubtitles(-0.5)
        break
      case 'h':
        if (isRange || cues.length === 0) return
        event.preventDefault()
        nudgeSubtitles(0.5)
        break
      case 'ArrowLeft':
        if (isRange) return
        event.preventDefault()
        seekTo(displayTime - 10)
        break
      case 'ArrowRight':
        if (isRange) return
        event.preventDefault()
        seekTo(displayTime + 10)
        break
      case 'j':
        if (isRange) return
        event.preventDefault()
        seekTo(displayTime - 10)
        break
      case 'l':
        if (isRange) return
        event.preventDefault()
        seekTo(displayTime + 10)
        break
      case 'n':
        if (isRange || !onNextEpisode) return
        event.preventDefault()
        onNextEpisode()
        break
      case 'p':
        if (isRange || !onPreviousEpisode) return
        event.preventDefault()
        onPreviousEpisode()
        break
      case '<':
        if (isRange) return
        event.preventDefault()
        setRateIndex((i) => (i - 1 + PLAYBACK_RATES.length) % PLAYBACK_RATES.length)
        break
      case '>':
        if (isRange) return
        event.preventDefault()
        setRateIndex((i) => (i + 1) % PLAYBACK_RATES.length)
        break
      default:
        return
    }
    wake()
  }

  const effectiveVolume = isMuted ? 0 : volume
  const VolumeIcon =
    effectiveVolume === 0 ? VolumeX : effectiveVolume < 0.5 ? Volume1 : Volume2
  const showChrome = !isPlaying || !isIdle
  const startupPhase =
    phase === 'discovering' ||
    phase === 'preparing' ||
    phase === 'buffering' ||
    phase === 'optimizing'
      ? phase
      : null
  const showStartup = startupPhase !== null && !error && !mediaError && !fileChoices
  const kicker = film.progressSeconds > 1 ? 'Continue watching' : 'Ready to play'
  const caption = subtitlesOn && subsArmed ? cueAt(cues, displayTime - subtitleDelay) : ''
  const choices = fileChoices?.length ? orderedFiles(fileChoices) : null

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={`${film.title} video player`}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onPointerDown={wake}
      onPointerMove={wake}
      onPointerLeave={() => {
        if (coarsePointer()) return
        if (isPlaying) setIsIdle(true)
      }}
      className={cn(
        'group/player glass relative aspect-video w-full overflow-hidden rounded-3xl p-0 outline-none',
        isFullscreen && 'rounded-none border-0',
        !showChrome && 'cursor-none',
      )}
    >
      <video
        ref={videoRef}
        poster={hasStarted ? undefined : mediaUrl(film.poster)}
        crossOrigin={streamNeedsCors(streamUrl) ? 'anonymous' : undefined}
        preload="metadata"
        playsInline
        onClick={() => {
          if (coarsePointer() && isPlaying && isIdle) {
            wake()
            return
          }
          togglePlay()
        }}
        onDoubleClick={toggleFullscreen}
        onPlay={() => {
          setIsPlaying(true)
          setHasStarted(true)
          wake()
        }}
        onPause={() => setIsPlaying(false)}
        onWaiting={() => setIsWaiting(true)}
        onLoadedData={() => releaseFreezeFrame()}
        onSeeked={() => releaseFreezeFrame()}
        onPlaying={(event) => {
          const raw = event.currentTarget.currentTime
          if (mode === 'transcode' && !fragmentReady.current && Number.isFinite(raw)) {
            if (absoluteClock) noteMediaTime(event.currentTarget)
            else acceptFragmentTime(raw)
          }
          releaseFreezeFrame()
          setIsWaiting(false)
          onPlaybackReady()
        }}
        onCanPlay={() => {
          setIsWaiting(false)
          onPlaybackReady()
        }}
        onLoadedMetadata={(event) => {
          event.currentTarget.playbackRate = PLAYBACK_RATES[rateIndex]
          event.currentTarget.volume = isMuted ? 0 : volume
          event.currentTarget.muted = isMuted
          const nextDuration = event.currentTarget.duration
          adoptElementDuration(nextDuration)
          if (mode !== 'transcode' && !didResume.current && resumeRef.current > 1) {
            didResume.current = true
            const target = resumeRef.current
            if (!Number.isFinite(nextDuration) || target < nextDuration - 5) {
              event.currentTarget.currentTime = target
            }
          }
        }}
        onDurationChange={(event) => adoptElementDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => noteMediaTime(event.currentTarget)}
        onEnded={() => {
          releaseFreezeFrame(true)
          setEnded(true)
          if (endSent.current) return
          endSent.current = true
          onEnded()
        }}
        onError={() => {
          if (
            hasStarted &&
            onNextEpisode &&
            playbackDuration >= 60 &&
            displayTime >= playbackDuration - 8
          ) {
            releaseFreezeFrame(true)
            setEnded(true)
            if (!endSent.current) {
              endSent.current = true
              onEnded()
            }
            return
          }
          const code = videoRef.current?.error?.code
          if (!hasStarted) {
            releaseFreezeFrame(true)
            setMediaError(
              code === 4
                ? 'This screen could not play that video stream.'
                : 'The video did not reach this screen. Try the episode again.',
            )
            onPlaybackReady()
            return
          }
          setIsWaiting(true)
          setSeekSlow(true)
        }}
        className="size-full bg-background object-contain"
      >
        <track kind="captions" />
      </video>

      <canvas
        ref={freezeCanvasRef}
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-0 size-full bg-background object-contain',
          !hasFreezeFrame && 'hidden',
        )}
      />

      {!hasStarted && !showStartup && !error && !fileChoices && (
        <div className="absolute inset-0">
          <img
            src={mediaUrl(film.poster)}
            alt=""
            className="absolute inset-0 size-full object-cover"
          />
          <div className="absolute inset-0 bg-linear-to-t from-background/90 via-background/20 to-transparent" />
          <div className="absolute inset-0 flex items-center justify-center">
            <button
              type="button"
              onClick={togglePlay}
              className="glass flex size-20 items-center justify-center rounded-full text-foreground transition-transform hover:scale-105 focus-visible:outline-2 sm:size-24"
            >
              <Play className="size-8 translate-x-0.5 fill-current" aria-hidden="true" />
              <span className="sr-only">Play {film.title}</span>
            </button>
          </div>
          <div className="absolute inset-x-0 bottom-0 flex flex-col gap-1 p-5 sm:p-8">
            <p className="font-mono text-xs uppercase tracking-widest text-primary">
              {film.magnetURI ? kicker : 'Paste a magnet to start'}
            </p>
            <p className="text-3xl font-semibold tracking-tight text-balance sm:text-5xl">
              {film.title}
            </p>
            {episodeLine(film) ? (
              <p className="text-sm text-muted-foreground">{episodeLine(film)}</p>
            ) : null}
          </div>
        </div>
      )}

      {(error || mediaError) && (
        <div
          role="alert"
          className="absolute inset-0 flex items-center justify-center bg-background/75 p-6 text-center"
        >
          <div className="glass flex max-w-md flex-col gap-2 rounded-3xl px-6 py-5">
            <p className="font-mono text-xs uppercase tracking-widest text-primary">
              {error ? ERROR_TITLE[error.code] || ERROR_TITLE.unknown : 'Playback failed'}
            </p>
            <p className="text-sm text-pretty text-muted-foreground">
              {error?.message || mediaError}
            </p>
          </div>
        </div>
      )}

      {choices && choices.length > 0 && !error && (
        <div className="absolute inset-0 flex items-center justify-center bg-background/75 p-4">
          <div className="glass flex max-h-full w-full max-w-lg flex-col gap-3 overflow-auto rounded-3xl p-4">
            <p className="font-mono text-xs uppercase tracking-widest text-primary">
              {choiceTitle || 'Choose a file'}
            </p>
            {choices.some((file) => file.episode) ? (
              <p className="-mt-1 text-sm text-muted-foreground">
                {choices.length} episodes
              </p>
            ) : null}
            <ul className="flex flex-col gap-2">
              {choices.map((file) => (
                <li key={file.index}>
                  <button
                    type="button"
                    onClick={() => onSelectFile(file.index)}
                    aria-current={file.index === activeFileIndex ? 'true' : undefined}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-2xl bg-glass-strong px-3 py-3 text-left text-sm hover:bg-foreground/15',
                      file.index === activeFileIndex && 'ring-1 ring-primary',
                    )}
                  >
                    <span className="min-w-0 truncate font-medium">{fileChoiceLabel(file)}</span>
                    <span className="flex shrink-0 items-center gap-1 font-mono text-xs text-muted-foreground">
                      {file.index === activeFileIndex ? 'Playing · ' : ''}
                      {watchState(fileProgress?.[String(file.index)])}
                      {formatBytes(file.length)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {onDismissChoices && (
              <button
                type="button"
                onClick={onDismissChoices}
                className="self-start rounded-full px-3 py-1.5 text-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              >
                Back
              </button>
            )}
          </div>
        </div>
      )}

      {showStartup && (
        <div
          role="status"
          className="absolute inset-0 flex items-center justify-center bg-background/55 p-6 text-center"
        >
          <div className="glass flex max-w-md flex-col items-center gap-3 rounded-3xl px-6 py-5">
            <span className="size-12 animate-spin rounded-full border-2 border-foreground/20 border-t-primary" />
            <p className="text-lg font-medium">{startupPhase ? STATUS_COPY[startupPhase].title : ''}</p>
            <p className="text-sm text-pretty text-muted-foreground">
              {startupPhase ? STATUS_COPY[startupPhase].body : ''}
            </p>
          </div>
        </div>
      )}

      {ended && onNextEpisode && !showStartup && !choices && !error && !mediaError && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/55 p-6">
          <button
            type="button"
            onClick={onNextEpisode}
            className="glass flex items-center gap-3 rounded-full px-5 py-3 text-sm font-medium"
          >
            <Play className="size-4 fill-current" aria-hidden="true" />
            Play next episode
          </button>
        </div>
      )}

      {hasStarted && isWaiting && !showStartup && (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center"
        >
          <div className="flex flex-col items-center gap-3">
            <span className="size-12 animate-spin rounded-full border-2 border-foreground/20 border-t-primary" />
            {seekSlow ? (
              <p className="glass max-w-xs rounded-2xl px-4 py-2 text-sm text-pretty text-muted-foreground">
                Still fetching that moment. Playback resumes when it arrives.
              </p>
            ) : (
              <span className="sr-only">Buffering</span>
            )}
          </div>
        </div>
      )}

      {hasStarted && caption ? (
        <div
          className={cn(
            'pointer-events-none absolute inset-x-4 flex justify-center px-2 sm:inset-x-10',
            showChrome ? 'bottom-24 sm:bottom-28' : 'bottom-6',
          )}
        >
          <p
            className={cn(
              'max-w-3xl rounded-md bg-black/75 px-3 py-1.5 text-center leading-snug font-medium whitespace-pre-line text-white',
              subtitleSize === 's' && 'text-sm sm:text-base',
              subtitleSize === 'm' && 'text-base sm:text-lg',
              subtitleSize === 'l' && 'text-lg sm:text-2xl',
            )}
          >
            {caption}
          </p>
        </div>
      ) : null}

      {hasStarted && (
        <>
          <div
            className={cn(
              'pointer-events-none absolute inset-x-0 top-0 flex items-center p-3 transition-opacity duration-300 sm:p-4',
              showChrome ? 'opacity-100' : 'opacity-0',
            )}
          >
            <span className="glass-subtle flex min-w-0 items-center gap-2 rounded-full px-3 py-1.5 text-xs">
              <span className="size-1.5 shrink-0 rounded-full bg-primary" />
              <span className="hidden shrink-0 text-muted-foreground sm:inline">Now playing</span>
              <span className="truncate font-medium">
                {film.title}
                {film.kind === 'series' && film.episode
                  ? ` · ${film.season ? `S${film.season} ` : ''}E${film.episode}`
                  : ''}
              </span>
            </span>
            {stats && !stats.paused && stats.downloadSpeed > 0 ? (
              <span className="glass-subtle ml-auto flex shrink-0 items-center gap-2 rounded-full px-3 py-1.5 font-mono text-xs tabular-nums">
                <span className="text-muted-foreground">{stats.numPeers} peers</span>
                <span className="text-foreground">{formatSpeed(stats.downloadSpeed)}</span>
              </span>
            ) : null}
          </div>

          <div
            className={cn(
              'glass absolute inset-x-2 bottom-2 flex flex-col gap-1 rounded-2xl px-3 pt-2 pb-2 transition-[opacity,translate] duration-300 sm:inset-x-4 sm:bottom-4 sm:px-4',
              showChrome
                ? 'translate-y-0 opacity-100'
                : 'pointer-events-none translate-y-2 opacity-0',
            )}
          >
            {playbackDuration > 0 && (
              <TrackSlider
                label="Seek"
                value={displayTime}
                max={playbackDuration}
                buffered={buffered}
                valueText={`${formatTime(displayTime)} of ${formatTime(playbackDuration)}`}
                formatHoverValue={formatTime}
                onChange={seekTo}
              />
            )}

            <div className="flex items-center gap-1 overflow-x-auto sm:gap-2">
              <ControlButton label={isPlaying ? 'Pause' : 'Play'} onClick={togglePlay}>
                {isPlaying ? (
                  <Pause className="size-5 fill-current" aria-hidden="true" />
                ) : (
                  <Play className="size-5 fill-current" aria-hidden="true" />
                )}
              </ControlButton>
              {onPreviousEpisode && (
                <ControlButton label="Previous episode" onClick={onPreviousEpisode}>
                  <SkipBack className="size-4" aria-hidden="true" />
                </ControlButton>
              )}
              {onNextEpisode && (
                <ControlButton label="Next episode" onClick={onNextEpisode}>
                  <SkipForward className="size-4" aria-hidden="true" />
                </ControlButton>
              )}
              <ControlButton
                label="Back 10 seconds"
                onClick={() => seekTo(displayTime - 10)}
                className="hidden sm:flex"
              >
                <RotateCcw className="size-4" aria-hidden="true" />
              </ControlButton>
              <ControlButton
                label="Forward 10 seconds"
                onClick={() => seekTo(displayTime + 10)}
                className="hidden sm:flex"
              >
                <RotateCw className="size-4" aria-hidden="true" />
              </ControlButton>

              <div className="flex items-center gap-1">
                <ControlButton
                  label={effectiveVolume === 0 ? 'Unmute' : 'Mute'}
                  onClick={toggleMute}
                >
                  <VolumeIcon className="size-5" aria-hidden="true" />
                </ControlButton>
                <TrackSlider
                  label="Volume"
                  value={effectiveVolume}
                  max={1}
                  step={0.01}
                  valueText={`${Math.round(effectiveVolume * 100)}%`}
                  onChange={(next) => {
                    setVolume(next)
                    setIsMuted(next === 0)
                  }}
                  className="hidden w-20 sm:flex"
                />
              </div>

              <p className="ml-2 font-mono text-xs tabular-nums text-muted-foreground">
                <span className="text-foreground">{formatTime(displayTime)}</span>
                {playbackDuration > 0 ? ` / ${formatTime(playbackDuration)}` : ''}
              </p>

              <div className="ml-auto flex items-center gap-1">
                {onOpenEpisodes && (
                  <ControlButton label="Choose episode" onClick={onOpenEpisodes}>
                    <ListVideo className="size-4" aria-hidden="true" />
                  </ControlButton>
                )}
                {cues.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleSubtitles}
                    aria-pressed={subtitlesOn}
                    aria-label={subtitlesOn ? 'Hide English subtitles' : 'Show English subtitles'}
                    title={subtitlesOn ? 'Hide English subtitles' : 'Show English subtitles'}
                    className={cn(
                      'flex h-9 min-w-9 items-center justify-center rounded-lg px-2 font-mono text-xs font-semibold transition-colors hover:bg-glass-strong',
                      subtitlesOn ? 'text-primary' : 'text-muted-foreground',
                    )}
                  >
                    CC
                  </button>
                )}
                {cues.length > 0 && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setSubtitleMenu((open) => !open)}
                      aria-expanded={subtitleMenu}
                      aria-label="Subtitle size and timing"
                      title="Subtitle size and timing (G / H shift timing)"
                      className="flex h-9 min-w-9 items-center justify-center rounded-lg px-2 text-xs font-semibold text-muted-foreground transition-colors hover:bg-glass-strong hover:text-foreground"
                    >
                      Aa
                    </button>
                    {subtitleMenu && (
                      <div className="glass absolute right-0 bottom-11 z-30 flex w-56 flex-col gap-3 rounded-2xl p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Size</span>
                          <div className="flex gap-1">
                            {(['s', 'm', 'l'] as const).map((size) => (
                              <button
                                key={size}
                                type="button"
                                aria-pressed={subtitleSize === size}
                                onClick={() => changeSubtitleSize(size)}
                                className={cn(
                                  'h-7 w-8 rounded-md font-semibold uppercase',
                                  subtitleSize === size
                                    ? 'bg-foreground text-background'
                                    : 'bg-glass-strong text-foreground',
                                )}
                              >
                                {size}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Timing</span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              aria-label="Show subtitles earlier"
                              onClick={() => nudgeSubtitles(-0.5)}
                              className="h-7 w-8 rounded-md bg-glass-strong font-semibold"
                            >
                              −
                            </button>
                            <button
                              type="button"
                              title="Reset timing"
                              onClick={() => setSubtitleDelay(0)}
                              className="h-7 min-w-14 rounded-md px-1 font-mono tabular-nums"
                            >
                              {subtitleDelay > 0 ? '+' : ''}
                              {subtitleDelay.toFixed(1)}s
                            </button>
                            <button
                              type="button"
                              aria-label="Show subtitles later"
                              onClick={() => nudgeSubtitles(0.5)}
                              className="h-7 w-8 rounded-md bg-glass-strong font-semibold"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setRateIndex((i) => (i + 1) % PLAYBACK_RATES.length)}
                  aria-label={`Playback speed ${PLAYBACK_RATES[rateIndex]}x`}
                  className="flex h-9 min-w-12 items-center justify-center rounded-lg px-2 font-mono text-xs text-foreground transition-colors hover:bg-glass-strong"
                >
                  {PLAYBACK_RATES[rateIndex]}x
                </button>
                {canPip && (
                  <ControlButton
                    label="Picture in picture"
                    onClick={togglePip}
                    className="hidden sm:flex"
                  >
                    <PictureInPicture2 className="size-4" aria-hidden="true" />
                  </ControlButton>
                )}
                <ControlButton
                  label={isFullscreen ? 'Exit full screen' : 'Full screen'}
                  onClick={toggleFullscreen}
                >
                  {isFullscreen ? (
                    <Minimize className="size-4" aria-hidden="true" />
                  ) : (
                    <Maximize className="size-4" aria-hidden="true" />
                  )}
                </ControlButton>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function ControlButton({
  label,
  onClick,
  className,
  children,
}: {
  label: string
  onClick: () => void
  className?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        'flex size-9 items-center justify-center rounded-lg text-foreground transition-colors hover:bg-glass-strong focus-visible:outline-2',
        className,
      )}
    >
      {children}
    </button>
  )
}
