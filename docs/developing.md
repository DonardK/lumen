# Developing

Package name `lumen`, version `0.1.0`. Package manager pin is `pnpm@12.3.4`. Electron `44` (Chromium 152). React 18. Vite 8. TypeScript for `src/` only. The main process is plain Node and is tested with `node --test`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite on `127.0.0.1:5173`, then Electron. The phone server still serves `dist/`, so run `npm run build` first if you care about the phone page. |
| `npm run build` | Production UI into `dist/` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | `node --test electron/*.test.js` |
| `npm start` | Electron against the dev server URL unless you set `LUMEN_USE_DIST=1` |
| `npm run dist:win` | UI build plus NSIS installer and a portable exe in `release/` |

`LUMEN_USE_DIST=1` makes an unpackaged Electron load `dist/index.html` instead of Vite. That is how a from-source run matches the packaged window.

Windows install, per user, with a desktop shortcut and a Start Menu entry:

`release/Lumen-0.1.0-setup.exe`

Installed location used on this machine: `%LOCALAPPDATA%\Programs\Lumen\Lumen.exe`. The app is not code-signed. Windows SmartScreen asks once: More info, then Run anyway.

Silent reinstall over that folder:

`Lumen-0.1.0-setup.exe /S /D=%LOCALAPPDATA%\Programs\Lumen`

`/D=` must be last and must not be quoted. Close Lumen first or the exe will be locked. App data is kept.

## Tests that matter

- `electron/metadata.test.js` — title parsing and TMDB movie/TV lookup
- `electron/episodes.test.js` and `electron/streamServer.test.js` — episode labels and file choice
- `electron/libraryRepair.test.js` — bad durations
- `electron/subtitles.test.js` and `electron/opensubtitles.test.js` — English track choice, release match, zip member
- `electron/windowState.test.js` — remembering the window on a display

There is no browser test harness. UI changes need the Electron window or the phone page.

## Layout

```
electron/     main process and node tests
src/          React UI
public/       placeholder artwork
build/        window and installer icons
dist/         production UI (generated)
release/      installer and portable exe (generated)
docs/         these notes
graphify-out/ generated code graph
```

After code changes, `graphify update .` refreshes the graph. It does not call an API.

## Icons

`scripts/make-icon.js` builds the amber aperture used by the window and the installer. Do not regenerate it from a placeholder logo.
