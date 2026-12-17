import type { TorrentFileInfo } from '@/types'

export function fileChoiceLabel(file: TorrentFileInfo) {
  if (file.label) return file.label
  const base = file.name.split(/[/\\]/).pop() || file.name
  return base
}

export function isEpisodeList(files: TorrentFileInfo[] | null | undefined) {
  return Boolean(files?.some((file) => file.episode))
}

export function orderedFiles(files: TorrentFileInfo[] | null | undefined) {
  return [...(files || [])].sort((a, b) => {
    const season = (a.season || 0) - (b.season || 0)
    if (season) return season
    const episode = (a.episode || 0) - (b.episode || 0)
    if (episode) return episode
    return a.index - b.index
  })
}

export function previousEpisode(files: TorrentFileInfo[] | null | undefined, fileIndex: number) {
  if (!files || files.length < 2) return null
  const sorted = orderedFiles(files)
  const at = sorted.findIndex((file) => file.index === fileIndex)
  if (at <= 0) return null
  return sorted[at - 1]
}

export function nextEpisode(files: TorrentFileInfo[] | null | undefined, fileIndex: number) {
  if (!files || files.length < 2) return null
  const sorted = orderedFiles(files)
  const at = sorted.findIndex((file) => file.index === fileIndex)
  if (at < 0) return null
  return sorted[at + 1] || null
}
