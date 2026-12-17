# Library and metadata

One torrent is one library card, keyed by info hash. A movie is one card. A season pack is also one card, for the show, and the card remembers which episode was playing.

## Movies and series

`electron/episodes.js` decides this from the release name and the video files.

- Two or more videos with episode numbers are a season pack. The picker is ordered by season and episode and labeled `S1 E2`, plus the TMDB episode title when it exists. The largest file is not the default.
- A single `S01E02` file is still a series episode. It does not ask for a choice.
- Similar-sized videos that are not episodes (two cuts of a movie) still ask “Choose a file”, and the label is the file name, not the folder.
- Samples, subtitles, and tiny extras are not choices. `Season of the Witch` is a movie. `Season 1` is a series.

`parseTitleYear` in `electron/metadata.js` strips scene tags and season markers. `The.Thing.1982.REMASTERED…ShAaNiG` becomes “The Thing”, 1982. `Invincible.Season.1.S01.2021…` becomes “Invincible”, 2021, season 1. A year that belongs to the title (`2001`, `1917`, `Blade Runner 2049`) is kept.

## TMDB

`describeAdded` calls `lookupMovie` or `lookupShow`. TV search uses `first_air_date_year`. If the year misses, it searches again and keeps the closest release. All-caps TMDB names are softened to title case. Genres become tags: `animation` or `live-action`, and `short` when the runtime or genre says so.

Posters are TMDB `w780` URLs. Missing posters use `public/placeholder.svg`, a dark tile, not a white box.

On startup, `libraryRepair.js` clears impossible durations (under 60 seconds, or shorter than the saved progress). `refreshEntryMetadata` then refetches TMDB when the poster is missing, the title does not match the parsed name, or a series is still stored as a movie. Existing watch progress is kept.

## Continue watching

`fileIndex` and `progressSeconds` are the last position. `episodeProgress` stores position and duration per file index, so switching episodes does not forget the others.

Opening a title with more than about 5 seconds watched resumes that file. A season pack that was never started opens the episode list instead of auto-playing file 0. Finishing an episode plays the next episode in the pack. After the last episode, or after a movie, playback stops.

Durations reported by a partial probe under 60 seconds are not saved over a real runtime. The card would otherwise say “0 min” or “<1 min” for a feature.

## Browsing

The sidebar filters are Home, Animation, Live action, Shorts, and Watchlist. Series are not a separate filter. An animated series shows under Animation. The card subtitle says `Season 1` instead of `Movie`.

The watchlist is a list of info hashes. Removing a library entry also drops it from the watchlist.
