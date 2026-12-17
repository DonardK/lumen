const assert = require('node:assert/strict')
const os = require('os')
const test = require('node:test')
const { DHT_BOOTSTRAP, PUBLIC_TRACKERS, TorrentManager } = require('./torrentManager')

test('public torrents use a live DHT bootstrap and public trackers', async () => {
  const manager = new TorrentManager({
    getCacheDir: () => os.tmpdir(),
    send() {},
  })
  try {
    const bootstrap = manager.client.dht._rpc.bootstrap.map(
      (node) => `${node.host}:${node.port}`,
    )
    assert.deepEqual(bootstrap, DHT_BOOTSTRAP)
    assert.equal(bootstrap.includes('router.bittorrent.com:6881'), false)

    const torrent = manager.client.add(
      'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel',
    )
    await new Promise((resolve) => setImmediate(resolve))
    for (const tracker of PUBLIC_TRACKERS) {
      assert.ok(torrent.announce.includes(tracker), tracker)
    }
  } finally {
    await manager.shutdown({ library: {}, keepCache: true })
  }
})

test('the phone proxy may reach only Lumen stream ports', () => {
  const fake = {
    transcode: { port: 5001 },
    direct: { servers: new Map([['a'.repeat(40), { port: 5002 }]]) },
  }
  const allowed = (port) => TorrentManager.prototype.isMediaPort.call(fake, port)
  assert.equal(allowed(5001), true)
  assert.equal(allowed(5002), true)
  assert.equal(allowed(9696), false)
  assert.equal(allowed(0), false)
})
