# Playback

The owner should be able to start, pause, seek, and resume without thinking about containers. The code picks the cheapest path that the video element can actually play.

## Three paths

`probeFile` in `electron/transcodeServer.js` reads the start of the file with ffprobe and classifies it.

| Delivery | When | What the player does |
| --- | --- | --- |
| `direct` | MP4/M4V with H.264 and AAC, or WebM with VP8/VP9 and Opus/Vorbis | WebTorrent’s own HTTP server. The element seeks with range requests. No ffmpeg. |
| `remux` | H.264 video that is not in a container the element will play (typical MKV) | ffmpeg copies the video (`-c copy`) and copies AAC audio, or encodes other audio to AAC. Output is a fragmented MP4. |
| `transcode` | HEVC, and anything else the element cannot play | ffmpeg encodes video with libx264 (`veryfast`, zerolatency, CRF 23). Sources taller than 1080p are scaled to 1080. |

`mode` on the stream result is only `direct` or `transcode`. Remux still uses `mode: "transcode"` because the element cannot seek inside that ffmpeg response. The UI uses `delivery` to decide the first-start message: converting versus a short buffer.

## Piece priority

`prioritizePlayback` deselects the rest of the torrent, selects the chosen file, and marks the opening and the end of that file as critical. The beginning starts playback. The end often holds the index needed for duration. Other files in a season pack are not downloaded until they are chosen.

On a seek during remux or transcode, a window of pieces around the estimated byte position is marked critical before ffmpeg starts.

## Seeking

Direct play sets `video.currentTime`. The browser asks for the byte range.

Remux and transcode cannot do that. ffmpeg is pointed at the local torrent HTTP URL, with `-ss` before `-i`, so it range-requests that timestamp instead of reading the file from the start of a pipe. Copied streams also get `-noaccurate_seek` so audio and video start on the same keyframe. `-rw_timeout` is 8 seconds. Reconnect is off, because retrying a missing torrent piece waits forever.

The desktop stream uses `-copyts -start_at_zero` and the `frag_discont` movflag, as Jellyfin does, so each new fragment keeps the movie's own timestamps and `currentTime` is the real movie time, even when a copied seek lands on an earlier keyframe. The player shows the requested time until the new source reports a time above zero. The phone's HLS stream still starts at zero, so the phone player keeps an `offset` and shows `offset + currentTime`. Volume and playback rate are applied again after the new source loads.

A seek must not kill the ffmpeg process that just replaced the old one. The previous HTTP request closes after the new one starts. The transcode server only stops a process if it is still the active command for that file.

The seek overlay is a spinner over the frame you left. After about 8 seconds it says the moment is still downloading. The poster is only for the opening play button. The full-screen “Starting playback” card is only for the first open of a file that must be converted.

## What still is not true

Seeking a remux or transcode still starts a new ffmpeg job. It does not keep an HLS playlist of segments, so a 10-second skip is not instant on a file that must be converted. A copied stream can land on the previous keyframe, a few seconds from the requested time. Do not “fix” that by piping the file into ffmpeg from byte zero.

## Peers

If no peers and no bytes arrive, the UI reports `no-peers`. A dead torrent stays dead. Do not hide that behind a longer spinner.

## Player controls

Keyboard, when the player is focused and a slider is not: space or `K` play/pause, `J` or left arrow back 10 seconds, `L` or right arrow forward 10 seconds, `P` previous episode, `N` next episode, `M` mute, `F` full screen, `C` subtitles, `G` and `H` shift subtitles 0.5 seconds earlier or later, `<` and `>` speed. Speeds are 1, 1.25, 1.5, 2, and 0.75. Picture in picture is available when the platform allows it. Volume and subtitle size are remembered in `localStorage`. The `Aa` button sets subtitle size (S, M, L) and timing. Timing resets when a new subtitle file loads.

For a series, the bar also has previous episode, next episode, and the episode list. Those controls stay on screen in full screen. Choosing an episode resumes that episode’s saved position. When the current episode ends, the next one in the pack starts on its own. After the last episode, or after a movie, playback stops. Up next is a button, not an autoplay.
