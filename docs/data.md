# Data and settings

Nothing in this file is a secret. Do not add key values here.

## On disk

| What | Where |
| --- | --- |
| Library, watchlist, settings, window bounds | `%APPDATA%\lumen\lumen.json` (electron-store, name `lumen`) |
| Torrent pieces | The cache folder in settings, or `%APPDATA%\lumen\torrent-cache` |
| Log | `%APPDATA%\lumen\logs\main.log` |
| `.env` read at startup | Current working directory, the app path, `%APPDATA%\lumen\.env`, the folder of the executable, and the portable exe directory |

The project `.env` is used when Lumen is started from the repo. The installed shortcut does not use the repo as its working directory. Keys still apply if they were copied into `%APPDATA%\lumen\.env` or saved into `lumen.json`.

`deleteAppDataOnUninstall` is false. Uninstalling the Windows app keeps the library.

## Settings fields

- `cacheDir` — where pieces are written
- `keepCacheOnClose` — if true, quitting does not delete pieces for titles still in the library
- `tmdbApiKey` — posters and titles. Env name: `TMDB_API_KEY`. Imported into settings once if settings are empty
- `opensubtitlesApiKey` — English subtitles when the torrent has none. Env name: `OPENSUBTITLES_API_KEY`
- `prowlarrUrl` — Prowlarr on this PC. Default when empty: `http://127.0.0.1:9696`. Env name: `PROWLARR_URL`
- `prowlarrApiKey` — lets Lumen ask Prowlarr for a magnet. Env name: `PROWLARR_API_KEY`. The phone never receives this key, and it cannot change the address

`.env` lines are `KEY=value`, no quotes, no spaces around `=`. Restart Lumen after editing them.

## Library entry

Stored per 40-character info hash:

- Identity: `magnetURI`, `title`, `year`, `posterUrl`, `tmdbId`, `kind` (`movie` or `series`), `season`, `episode`
- Presentation: `overview`, `genre`, `director`, `tags`
- Playback: `fileIndex`, `progressSeconds`, `durationSeconds`, `episodeProgress`
- Bookkeeping: `addedAt`, `lastWatchedAt`, `cachePath`

`cachePath` must stay inside the cache directory. The store rejects a library write that points elsewhere.

## Local UI memory

These are in the browser `localStorage` of the Electron window, not in `lumen.json`:

- `lumen:volume`, `lumen:muted`
- `lumen:subtitles`

The phone has its own `localStorage`. Volume on the phone does not change the PC.
