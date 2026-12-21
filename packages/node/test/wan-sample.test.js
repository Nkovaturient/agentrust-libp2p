import { createNode } from '../src/createNode.js'
import { assertPublicWanAddr } from '../src/wanSample.js'

describe('WAN sample address guard', () => {
  test('accepts a public ip4 WebSocket multiaddr', () => {
    expect(assertPublicWanAddr('/ip4/203.0.113.10/tcp/9001/ws')).toBe(
      '/ip4/203.0.113.10/tcp/9001/ws'
    )
  })

  test('rejects loopback, private, and non-ws addresses', () => {
    expect(() => assertPublicWanAddr('/ip4/127.0.0.1/tcp/9001/ws')).toThrow(/public IP/)
    expect(() => assertPublicWanAddr('/ip4/0.0.0.0/tcp/9001/ws')).toThrow(/public IP/)
    expect(() => assertPublicWanAddr('/ip4/10.0.0.2/tcp/9001/ws')).toThrow(/public IP/)
    expect(() => assertPublicWanAddr('/ip4/192.168.1.2/tcp/9001/ws')).toThrow(/public IP/)
    expect(() => assertPublicWanAddr('/ip4/172.16.0.2/tcp/9001/ws')).toThrow(/public IP/)
    expect(() => assertPublicWanAddr('/ip4/169.254.1.1/tcp/9001/ws')).toThrow(/public IP/)
    expect(() => assertPublicWanAddr('/ip6/::1/tcp/9001/ws')).toThrow(/public IP/)
    expect(() => assertPublicWanAddr('/ip4/203.0.113.10/tcp/9001')).toThrow(/WebSockets/)
  })
})

describe('createNode announceAddrs', () => {
  test('announced address appears in getMultiaddrs when set', async () => {
    const announce = '/ip4/203.0.113.10/tcp/9001/ws'
    const node = await createNode({
      listenAddr: '/ip4/127.0.0.1/tcp/0/ws',
      announceAddrs: [announce]
    })
    try {
      const addrs = node.libp2p.getMultiaddrs().map(a => a.toString())
      expect(addrs.some(a => a.startsWith(announce))).toBe(true)
    } finally {
      await node.libp2p.stop()
    }
  })
})
