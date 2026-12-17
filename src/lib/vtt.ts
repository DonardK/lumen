import type { SubtitleCue } from '@/types'

export type { SubtitleCue }

export function cueAt(cues: SubtitleCue[], time: number) {
  if (!Number.isFinite(time)) return ''
  for (const cue of cues) {
    if (time >= cue.start && time < cue.end) return cue.text
  }
  return ''
}
