# Architecture

Lumen is an Electron app. The window is a React interface. The Node side owns torrents, ffmpeg, the library, and the phone server. One process serves both screens, so they share one library and one download.

```
Phone browser  --HTTP :4780-->  remoteServer.js  --calls-->  TorrentManager
Desktop window --preload IPC-->  main.js          --calls-->  TorrentManager
                                                              |-- WebTorrent
                                                              |-- DirectServer (byte range)
                                                              |-- TranscodeServer (ffmpeg)
                                                              |-- subtitles / OpenSubtitles
                                                              '-- electron-store library
```

## Processes

| Piece | Where | Role |
| --- | --- | --- |
| `electron/main.js` | Main process | Window, IPC, TMDB lookup, library repair, starts the phone server |
| `electron/preload.js` | Isolated bridge | Exposes `window.api` to the desktop page only |
| `src/` | Renderer | The streaming UI. Uses `window.api` |
| `src/remote-client.ts` | Renderer, phone only | If `window.api` is missing, talks to the phone server instead |
| `electron/torrentManager.js` | Main | Add, focus, select, remove torrents. Starts subtitle lookup |
| `electron/streamServer.js` | Main | Which files are playable, piece priority, direct HTTP server |
| `electron/transcodeServer.js` | Main | Probe, remux, or transcode to fragmented MP4 |
| `electron/remoteServer.js` | Main | LAN page and API on port 4780 |
| `electron/store.js` | Main | Library, watchlist, settings, window position |

Only one instance runs (`requestSingleInstanceLock`). A second launch focuses the existing window.

## How a title starts

1. The UI calls `addTorrent` with a magnet, an `http(s)` `.torrent` URL, or a local `.torrent` path.
2. WebTorrent fetches metadata. `chooseVideoFiles` drops samples and non-video files.
3. A season pack (two or more episode-sized videos) asks the owner to pick an episode. A single movie file starts immediately.
4. `describeAdded` parses the release name and asks TMDB for a movie or a TV show.
5. `selectFile` probes the chosen file and returns a stream URL plus `direct`, `remux`, or `transcode`.
6. Subtitles load in the background and arrive later as cue lists. Playback does not wait for them.
7. Progress is saved every few seconds and on exit.

## Desktop versus phone

The desktop page is loaded from the Vite dev server (`npm run dev`) or from `dist/index.html` (packaged app, or `LUMEN_USE_DIST=1`). It always has the preload bridge.

The phone page is the same built UI, served by `remoteServer.js`. It has no preload, so `installRemoteApi()` in `src/main.tsx` installs a fetch client. Video is not fetched from `127.0.0.1` on the phone. The server rewrites stream URLs to `http://<pc>:4780/media?...` and proxies them to the local torrent or ffmpeg server. Direct files stay on that proxy. Remux and transcode are rewritten to an HLS playlist, because a phone browser will not play the fragmented MP4 the desktop uses. The proxy must stay open for the whole response. Closing it when the GET headers arrive kills playback on the phone while the desktop, which connects directly, keeps working.

## Security boundary

The phone server listens on all interfaces, but only on the LAN. Every request needs the session token (`?k=`, the `x-lumen-token` header, or the `lumen_session` cookie). The media proxy only forwards to Lumen's own stream servers on `127.0.0.1` (the torrent and ffmpeg ports), not to other local services. Settings sent to the phone omit the TMDB and OpenSubtitles keys, and the phone cannot overwrite those keys or the cache folder.

The desktop content security policy allows images from TMDB and media from this app and `127.0.0.1`. Do not widen that to the public internet.
