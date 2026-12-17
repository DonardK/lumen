# Interface

The UI is a dark, glass-style library. The product name in the window is Lumen. The amber mark is an aperture, not a leftover template logo.

## Layout

- Sidebar (desktop) and bottom bar (narrow screens): Home, Series, Animation, Live action, Shorts, Watchlist, download count, Settings.
- Top bar: a title search or a magnet field, play, open a `.torrent` file. A magnet, a `.torrent` URL, paste, drop, or the file button all call the same start path. Any other text asks Prowlarr for torrent links. Pick one result to play it. The raw link stays on this PC.
- Hero: the video player, then title, year, runtime, genre, director or creator, overview, watchlist, share, remove. A series shows the season and episode. “Up next” is the next episode, or the next library title after the season ends.
- Continue watching (Home only): started, unfinished titles, most recent first.
- Grid: posters, progress bar, resume label. The current title is marked.
- Episode list: each episode shows `Watched` or the percent watched.

Settings is a dialog: cache folder, keep downloads, the phone link for this run, TMDB key, Prowlarr, OpenSubtitles key.

Empty posters use the dark placeholder in `public/placeholder.svg`.

## Player chrome

Play, previous and next episode when the title is a series, back and forward 10 seconds, volume, speed, the episode list, subtitles and subtitle size and timing (when a track exists), picture in picture, full screen. Once playback has started, a skip holds the frame you left until the next one is ready, instead of the poster. Hovering the progress bar shows the time under the pointer. The episode controls are part of the player, so they are there in full screen. A drag-and-drop hint covers the window when a file is dragged over it.

Startup states, in order: finding peers, checking the file, waiting for bytes, or starting a conversion. Errors use a short code: invalid link, no peers, no playable video, ffmpeg, or unknown.

## Personal details that are easy to break

- Do not replace the dark placeholder with a white or generic stock image.
- Do not show release-group junk in the title. Parsing belongs in `parseTitleYear` and `episodes.js`.
- Do not show “0 min” for a feature. Sub-minute probe durations are discarded.
- Episode buttons show the short label (`S1 E2`), not the full path. The path is truncated and every row looks the same.
- Series metadata is a TV lookup. A movie lookup for “Invincible” will not get the show poster.
