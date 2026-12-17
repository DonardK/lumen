const assert = require('node:assert/strict')
const fs = require('fs')
const test = require('node:test')
const {
  chooseLink,
  createProwlarrSearch,
  downloadTorrent,
  isPrivateHost,
  normalizeBase,
  presentHit,
} = require('./prowlarr')

test('normalizeBase keeps a local Prowlarr address and rejects secrets in the URL', () => {
  const url = normalizeBase('http://127.0.0.1:9696/')
  assert.equal(url.origin, 'http://127.0.0.1:9696')
  assert.throws(() => normalizeBase('http://user:secret@127.0.0.1:9696'), /key field/)
  assert.throws(() => normalizeBase('file:///tmp/prowlarr'), /http or https/)
})

test('private hosts are recognized', () => {
  assert.equal(isPrivateHost('127.0.0.1'), true)
  assert.equal(isPrivateHost('192.168.1.3'), true)
  assert.equal(isPrivateHost('169.254.169.254'), true)
  assert.equal(isPrivateHost('10.1.1.1'), true)
  assert.equal(isPrivateHost('indexer.example'), false)
})

test('chooseLink prefers a magnet and skips usenet', () => {
  const magnet = chooseLink({
    protocol: 'torrent',
    magnetUrl: 'magnet:?xt=urn:btih:' + 'a'.repeat(40) + '&dn=Example',
    downloadUrl: 'http://127.0.0.1:9696/1/download?apikey=secret',
  })
  assert.equal(magnet.kind, 'magnet')
  assert.match(magnet.value, /^magnet:\?xt=urn:btih:a{40}/)
  assert.equal(chooseLink({ protocol: 'usenet', magnetUrl: 'magnet:?xt=urn:btih:' + 'b'.repeat(40) }), null)
  const fromHash = chooseLink({ infoHash: 'c'.repeat(40), title: 'Show' })
  assert.match(fromHash.value, /^magnet:\?xt=urn:btih:c{40}&dn=Show$/)
})

test('public search results do not include the download link or the API key', () => {
  const shown = presentHit(
    {
      title: 'Example\n1080p',
      size: 1000,
      seeders: 4,
      indexer: 'Test',
      magnetUrl: 'magnet:?xt=urn:btih:' + 'a'.repeat(40),
      downloadUrl: 'http://127.0.0.1:9696/1/download?apikey=supersecret',
    },
    'id1',
  )
  assert.equal(shown.id, 'id1')
  assert.equal(JSON.stringify(shown).includes('supersecret'), false)
  assert.equal(JSON.stringify(shown).includes('magnet:'), false)
  assert.equal(shown.title.includes('\n'), false)
})

test('search stores a magnet and resolve returns it without the raw Prowlarr URL', async () => {
  const hash = 'd'.repeat(40)
  const searcher = createProwlarrSearch({
    fetchImpl: async (url, options) => {
      assert.match(String(url), /\/api\/v1\/search\?/)
      assert.equal(options.headers['X-Api-Key'], 'key')
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            protocol: 'torrent',
            title: 'Example',
            size: 50,
            seeders: 2,
            indexer: 'Test',
            magnetUrl: `magnet:?xt=urn:btih:${hash}&dn=Example`,
            downloadUrl: 'http://127.0.0.1:9696/1/download?apikey=supersecret',
          },
        ],
      }
    },
  })
  const found = await searcher.search({
    baseUrl: 'http://127.0.0.1:9696',
    apiKey: 'key',
    query: 'Example',
  })
  assert.equal(found.results.length, 1)
  assert.equal(JSON.stringify(found).includes('supersecret'), false)
  const resolved = await searcher.resolve(found.results[0].id)
  assert.equal(resolved.tempFile, '')
  assert.match(resolved.input, new RegExp(`^magnet:\\?xt=urn:btih:${hash}`))
})

test('a torrent download may leave Prowlarr for a public host and stops at a private one', async () => {
  const torrent = Buffer.from('d4:infod4:name4:testee')
  const origin = 'http://127.0.0.1:9696'
  await assert.rejects(
    downloadTorrent(`${origin}/1/download?apikey=secret`, origin, async () => ({
      status: 302,
      ok: false,
      headers: { get: () => 'http://127.0.0.1:9/secret.torrent' },
    })),
    /private address/,
  )
  const file = await downloadTorrent(`${origin}/1/download?apikey=secret`, origin, async (url) => {
    if (String(url).includes('indexer.example')) {
      return {
        status: 200,
        ok: true,
        headers: { get: () => '' },
        arrayBuffer: async () => Uint8Array.from(torrent).buffer,
      }
    }
    return {
      status: 302,
      ok: false,
      headers: { get: () => 'https://indexer.example/file.torrent' },
    }
  })
  try {
    assert.match(file, /\.torrent$/)
    assert.equal(fs.readFileSync(file)[0], 0x64)
  } finally {
    fs.rmSync(file, { force: true })
  }
})
