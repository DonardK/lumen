// Phone stream URLs are /media?src=<encoded local url>. The encoded form
// turns ".m3u8?" into ".m3u8%3F", so the check has to open the src parameter.
export function isHlsPlaybackUrl(streamUrl: string) {
  try {
    const url = new URL(streamUrl)
    const src = url.searchParams.get('src') || `${url.pathname}${url.search}`
    return /\.m3u8(?:$|\?)/i.test(src)
  } catch {
    return /\.m3u8/i.test(streamUrl)
  }
}
