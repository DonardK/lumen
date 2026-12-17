# Subtitles

English only. The owner asked for that explicitly. Other languages are ignored. No subtitle is better than the wrong episode or the wrong show.

Captions are drawn by the player from cue times. They are not burned into the video. The **CC** button and the `C` key toggle them. The preference is `localStorage` key `lumen:subtitles` (`0` hides them). Default is on.

## Where a track comes from

`TorrentManager._prepareSubtitles` runs after a file is selected. It does not block the first frame.

1. A sidecar in the torrent (`.srt`, `.vtt`, `.ass`, `.ssa`) whose episode code matches the video. If the video is `S01E02`, a file that is only `Show.en.srt` or `S01E01` is not used.
2. An embedded text track (SubRip, ASS, SSA, WebVTT, `mov_text`) whose language looks English. Bitmap tracks (`hdmv_pgs_subtitle`, `dvd_subtitle`) are skipped.
3. OpenSubtitles, only when the steps above find nothing and an API key exists.

ASS/SSA sidecars and embedded tracks are converted to WebVTT with ffmpeg. SRT is converted in process. Cues are parsed and sent to the UI as `{ start, end, text }`. The label is `English` or `English · S1 E2`.

## OpenSubtitles

The key is `OPENSUBTITLES_API_KEY` in `.env`, or `opensubtitlesApiKey` in settings. Never put the value in docs, logs, or commits.

For a series, the request is refused unless both season and episode are known. The episode number comes from the file name (`S01E02`, `1x02`, or a lone `E02`), not from whichever episode was watched last. A pack title like `S01E01-E08` must not override `S01E02` in the file name. Searching the show id with no episode returns unrelated movies. That path is closed.

Among English hits for that episode, the picker prefers a release that resembles the file (1080p, WEB-DL, HEVC) over a more popular file from another cut (720p, x264, Amazon). Hearing-impaired tracks lose to a normal track. Machine translations and forced-only tracks are skipped. If the download is a zip of a whole season, the member for this episode is used. A zip that only contains other episodes is discarded.

If the file on disk is complete, its OpenSubtitles hash is tried first. A hash hit is the same file the owner is playing.

## Timing

Cue times are seconds from the start of the episode. Direct play compares them to `video.currentTime`. Remux and transcode compare them to the real start of the new fragment plus the fragment clock, because ffmpeg’s new response starts at zero. A copied seek lands on the previous keyframe, a few seconds before the requested time. The first ffmpeg progress line reports that gap as a negative `time=`, and the player moves the subtitle clock back to that frame. Do not add the offset again, and do not keep the previous fragment’s `currentTime` after the source changes.

## Known gaps

- PGS and VobSub cannot become text cues. They are omitted on purpose.
- A release with no English text track and no API key gets no captions.
- A matching subtitle can still be a second or two off when the only available file is a different encode. Prefer a closer release name over download count.
