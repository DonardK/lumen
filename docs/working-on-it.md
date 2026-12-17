# Working on it

Read [Purpose](purpose.md) before adding a feature. The owner is one person watching torrents he supplied. Polish the path he already uses. Do not turn Lumen into a public streaming site.

## Safe changes

- Keep one library entry per torrent. Episode state hangs off that entry (`fileIndex`, `episode`, `episodeProgress`).
- Parse names in `electron/metadata.js` and `electron/episodes.js`. Add a unit test for every new release-name example. The existing tests cover real titles from this library (The Thing, Friday, Invincible).
- Classify playback in `probeFile`. Do not send MKV to the video element and hope. Do not re-encode H.264 just because the container is MKV.
- Subtitles stay a side track. Match the episode and the release. If you are unsure, show nothing.
- The phone and the desktop must keep calling the same `TorrentManager`. A second library on the phone will drift.
- Secrets stay in `.env` and `%APPDATA%\lumen`. Redact them in the phone settings API. Prowlarr download URLs contain the API key, so the window only receives a result id. The phone cannot change the Prowlarr address or key.

## Easy to regress

- Killing ffmpeg from the old request’s `close` handler. Seek then spins forever.
- Piping the torrent file into ffmpeg and using `-ss` on that pipe. Seek reads from byte zero and stalls.
- Destroying the phone media proxy when the incoming GET is parsed. The desktop still plays. The phone stays on “Starting playback”.
- Sending the desktop fragmented MP4 URL to the phone. The phone needs the HLS playlist for any file that is not direct play.
- Hiding the large play button before the phone has actually started playback. Autoplay is often blocked, and the controls can disappear on touch.
- Saving a one-second probe as the movie duration.
- Taking the text before the first year and leaving `Season 1 S01` in the title when the year comes after the season.
- Letting the last-watched episode number override `S01E02` in the file name.
- Searching OpenSubtitles with only the show id.
- Using the most-downloaded subtitle when it is a different resolution or codec.
- Removing `-copyts`, `-start_at_zero` or `frag_discont` from the desktop stream. Electron then counts from zero again, and captions drift by the keyframe gap after every seek.
- A white poster placeholder.
- Replacing the DHT bootstrap with WebTorrent’s default. `router.bittorrent.com` and `router.utorrent.com` no longer answer, so every magnet reports no peers. Keep `dht.libtorrent.org`.

## Current limits, on purpose or not yet done

- Remux and transcode seeking restart ffmpeg. They do not use a retained HLS segment list, so skips on HEVC are slower than direct play.
- One ffmpeg output per file. Starting the same title on the phone replaces the desktop stream.
- The phone link is shown in Settings while Lumen is open. It changes every launch. Do not copy it into a committed file.
- The installed shortcut is whatever was last packaged. A from-source `electron .` run is newer until `npm run dist:win` is installed over `%LOCALAPPDATA%\Programs\Lumen`.
- Bitmap subtitles are not displayed.

## When you finish

Run `npm test` and `npm run typecheck`. If you changed the UI, rebuild `dist/` before judging the phone page. If you changed the main process and the owner uses the shortcut, package and reinstall. Leave `%APPDATA%\lumen` alone except when he asked you to load a key or repair the library.
