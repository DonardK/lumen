# Purpose

The owner wants a streaming platform for himself only. He plays movies and series from torrent or magnet links he already has. The goal is the best personal experience: dark, quiet UI, correct titles and posters, resume where he left off, episode lists that name the episode, English subtitles that match the file, and seeking that does not freeze.

Lumen is not a public website, a multi-user service, or a hosted catalog. There is one library, on this computer.

## What “good” means

- Paste a magnet, a `.torrent` URL, or drop a `.torrent` file and start watching without a manual setup step. A title search asks Prowlarr, on this PC, for a magnet, then uses that same path.
- A movie looks like a movie: clean title, year, poster, overview.
- A season pack looks like a series: show name, season, and a list of episodes (`S1 E2 · Here Goes Nothing`), not eight copies of the same filename.
- Playback starts quickly. Files the player can use are not re-encoded. Seeking shows a spinner, not a stuck “optimizing” screen.
- English subtitles appear when a matching track exists. The wrong episode or the wrong release is worse than no subtitles.
- Watch position, window placement, and the library survive restarts. Uninstalling the app does not delete that data.
- A phone on the same Wi-Fi can open the same library. The PC still does the downloading and playback work.

## What not to build

- Do not host the torrent client, the video files, or the library on Cloudflare or any public cloud. The phone is a screen for this PC. A cloud copy would not have the torrents and would not stay in sync.
- Do not add accounts, sharing with other people, or a remote catalog.
- Do not commit or print API keys. They live in `.env` and in the local settings store.
- Do not burn image subtitles (PGS, VobSub) into the video. That forces a slow transcode and breaks seeking.
- Do not treat a season pack as one movie, and do not reuse one subtitle file for every episode.
