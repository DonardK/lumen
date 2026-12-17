# Phone

The phone is another screen for the PC. It is not a second copy of the app in the cloud.

On the same Wi-Fi, the browser opens:

`http://<this-pc-lan-ip>:4780/?k=<session token>`

The address is in Settings while Lumen is open, and it is also logged at startup as `phone`. The usual LAN address is a `192.168.` interface. Other adapters (VPN, virtual) are listed too. Use the one the phone can actually route to.

The token changes every launch. The link works only while that Lumen process is open. Closing the window stops the page.

## What the phone can do

The page is the same UI as the desktop. Paste a magnet, pick an episode, watch, resume, toggle the watchlist, and use English subtitles. Progress writes into the same library, so the PC and the phone stay on the same episode.

A file the desktop can play directly is proxied as-is. A file that must be remuxed or transcoded is an HLS playlist whose address ends in `index.m3u8`, which is what a phone browser will actually play. The pieces still come from this PC. While that episode is open, ffmpeg on the PC runs at normal speed. Starting another episode, or quitting Lumen, stops it.

If the browser blocks autoplay, the large play button stays until playback has actually started. A tap on the picture brings the controls back.

File dialogs (open a `.torrent` from disk, pick a cache folder) exist only on the desktop. Dragging a file onto the phone page does nothing useful.

## What it is not

Do not deploy this to Cloudflare, Vercel, or any public host. Workers and static hosting cannot run WebTorrent plus ffmpeg against the owner’s disk. A public URL would also expose the library and the session.

Away from home, the right shape is a private tunnel back to this PC (Tailscale, or a Cloudflare Tunnel that only reaches this machine). The tunnel is a path to the existing server. It is not a reason to move torrents or the library off the PC.

## Network

Port `4780`, all interfaces. Windows Firewall may block other devices until Electron is allowed on private networks. A rule for that port needs an elevated shell. The media proxy and the API share this port, so allowing the page is not enough if you later split video onto another port.

Anyone on the Wi-Fi who has the current link can control playback. The token is the lock. Do not print it into a committed file.
