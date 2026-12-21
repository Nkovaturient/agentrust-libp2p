/**
 * One-shot WAN revocation delay sample.
 * Verifier clock times GossipSub delivery. The RPC reply is not the revocation.
 * Loopback and private dial targets are refused.
 */

import { multiaddr } from '@multiformats/multiaddr'
import { TrustManager } from '@agentrust/trust'
import { REVOCATION_TOPIC } from '@agentrust/trust/revocation'
import { createNode } from './createNode.js'

export const WAN_SAMPLE_PROTOCOL = '/agentrust/1.0.0/wan-sample'

const PROPAGATION_TIMEOUT_MS = 30_000
const MESH_TIMEOUT_MS = 20_000
const PING_ROUNDS = 5

function roundMs (value) {
  return Math.round(value * 1000) / 1000
}

function median (samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function isPrivateV4 (parts) {
  const [a, b] = parts
  if (a === 10) return true
  if (a === 127) return true
  if (a === 0) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

function isPrivateV6 (host) {
  const h = host.toLowerCase()
  if (h === '::' || h === '::1') return true
  if (h.startsWith('fe80:')) return true
  if (h.startsWith('fc') || h.startsWith('fd')) return true
  return false
}

/**
 * Refuse loopback, unspecified, link-local, and RFC1918 dial targets.
 * Requires an /ip4 or /ip6 multiaddr that ends with /ws.
 * @param {string} addr
 * @returns {string}
 */
export function assertPublicWanAddr (addr) {
  if (typeof addr !== 'string' || addr.length === 0) {
    throw new Error('WAN dial address must be a non-empty multiaddr string')
  }
  let ma
  try {
    ma = multiaddr(addr)
  } catch {
    throw new Error('WAN dial address is not a valid multiaddr')
  }
  const s = ma.toString()
  const protoNames = ma.protos().map(p => p.name)
  if (!protoNames.includes('ws') && !protoNames.includes('wss')) {
    throw new Error('WAN dial address must use WebSockets (/ws)')
  }

  const ip4 = ma.stringTuples().find(([code]) => code === 4)
  const ip6 = ma.stringTuples().find(([code]) => code === 41)
  if (!ip4 && !ip6) {
    throw new Error('WAN dial address must include /ip4 or /ip6')
  }
  if (ip4) {
    const host = String(ip4[1] ?? '')
    const parts = host.split('.').map(n => Number(n))
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
      throw new Error('WAN dial address has an invalid IPv4 host')
    }
    if (isPrivateV4(parts)) {
      throw new Error('WAN dial address must be a public IP (refused loopback/private)')
    }
  }
  if (ip6) {
    const host = String(ip6[1] ?? '')
    if (isPrivateV6(host)) {
      throw new Error('WAN dial address must be a public IP (refused loopback/private)')
    }
  }
  return s
}

async function readJsonLine (stream) {
  const decoder = new TextDecoder()
  let buf = ''
  for await (const chunk of stream.source) {
    buf += decoder.decode(chunk.subarray(), { stream: true })
    const nl = buf.indexOf('\n')
    if (nl !== -1) {
      return JSON.parse(buf.slice(0, nl))
    }
  }
  throw new Error('stream closed before a JSON line arrived')
}

async function writeJsonLine (stream, value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value) + '\n')
  await stream.sink([bytes])
}

async function requestJson (libp2p, dialTarget, body) {
  const stream = await libp2p.dialProtocol(dialTarget, WAN_SAMPLE_PROTOCOL)
  try {
    let response
    await Promise.all([
      writeJsonLine(stream, body),
      (async () => {
        response = await readJsonLine(stream)
      })()
    ])
    return response
  } finally {
    await stream.close?.().catch(() => {})
  }
}

function meshPeerIds (libp2p) {
  return libp2p.services.pubsub.getMeshPeers(REVOCATION_TOPIC).map(peerId => peerId.toString())
}

async function waitFor (predicate, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`condition not met within ${timeoutMs}ms`)
}

/**
 * Start the issuer side of the measurement protocol.
 * @param {object} opts
 * @param {string} opts.listenAddr
 * @param {string[]} opts.announceAddrs
 * @returns {Promise<{ libp2p, peerId, trustManager, stop: () => Promise<void> }>}
 */
export async function startWanIssuer ({ listenAddr, announceAddrs }) {
  for (const addr of announceAddrs) {
    assertPublicWanAddr(addr)
  }
  const { libp2p, peerId, privateKey } = await createNode({ listenAddr, announceAddrs })
  const trustManager = new TrustManager({ peerId, privateKey, libp2p })
  await trustManager.start()

  /** @type {Map<string, { tokenId: string, subjectPeerId: string }>} */
  const issued = new Map()

  await libp2p.handle(WAN_SAMPLE_PROTOCOL, async ({ stream, connection }) => {
    try {
      const req = await readJsonLine(stream)
      const remotePeerId = connection.remotePeer.toString()
      let res
      if (req?.type === 'ping') {
        res = { ok: true, type: 'pong' }
      } else if (req?.type === 'issue') {
        const chain = await trustManager.issue({
          subjectPeerId: remotePeerId,
          action: 'relay:forward',
          delegatable: false
        })
        const tokenId = chain[0].tokenId
        issued.set(tokenId, { tokenId, subjectPeerId: remotePeerId })
        res = { ok: true, type: 'issue', chain }
      } else if (req?.type === 'revoke') {
        const tokenId = req.tokenId
        const record = typeof tokenId === 'string' ? issued.get(tokenId) : null
        if (!record || record.subjectPeerId !== remotePeerId) {
          res = { ok: false, error: 'unknown token for this peer' }
        } else {
          await trustManager.revoke({ tokenId, reason: 'wan-sample' })
          issued.delete(tokenId)
          res = { ok: true, type: 'revoke' }
        }
      } else {
        res = { ok: false, error: 'unknown request' }
      }
      await writeJsonLine(stream, res)
    } catch (err) {
      try {
        await writeJsonLine(stream, { ok: false, error: err.message ?? String(err) })
      } catch {
        // ignore write failures on a broken stream
      }
    }
  })

  return {
    libp2p,
    peerId,
    trustManager,
    stop: async () => {
      await libp2p.unhandle(WAN_SAMPLE_PROTOCOL).catch(() => {})
      await libp2p.stop().catch(() => {})
    }
  }
}

/**
 * Dial a public issuer and time GossipSub revocation delivery.
 * @param {object} opts
 * @param {string} opts.dialAddr — public /ip4|/ip6 ... /ws multiaddr
 * @returns {Promise<object>}
 */
export async function measureWanRevocationDelay ({ dialAddr }) {
  const publicAddr = assertPublicWanAddr(dialAddr)
  const verifier = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
  const trustManager = new TrustManager({
    peerId: verifier.peerId,
    privateKey: verifier.privateKey,
    libp2p: verifier.libp2p
  })
  await trustManager.start()

  try {
    await verifier.libp2p.dial(multiaddr(publicAddr))
    await waitFor(() => meshPeerIds(verifier.libp2p).length >= 1, MESH_TIMEOUT_MS)

    const pingSamples = []
    for (let i = 0; i < PING_ROUNDS; i++) {
      const t0 = performance.now()
      const pong = await requestJson(verifier.libp2p, multiaddr(publicAddr), { type: 'ping' })
      if (!pong?.ok) throw new Error(`ping failed: ${pong?.error ?? 'no reply'}`)
      pingSamples.push(roundMs(performance.now() - t0))
    }
    const pathRttMs = roundMs(median(pingSamples))

    const issued = await requestJson(verifier.libp2p, multiaddr(publicAddr), { type: 'issue' })
    if (!issued?.ok || !Array.isArray(issued.chain)) {
      throw new Error(`issue failed: ${issued?.error ?? 'no chain'}`)
    }
    const chain = issued.chain
    const tokenId = chain[0]?.tokenId
    if (typeof tokenId !== 'string') throw new Error('issue returned no tokenId')

    const before = await trustManager.verify({ chain, claimedSubject: verifier.peerId })
    if (!before.valid) throw new Error(`token did not verify before revoke: ${before.reason}`)

    const t0 = performance.now()
    const revoked = await requestJson(verifier.libp2p, multiaddr(publicAddr), {
      type: 'revoke',
      tokenId
    })
    const requestRttMs = roundMs(performance.now() - t0)
    if (!revoked?.ok) throw new Error(`revoke failed: ${revoked?.error ?? 'no reply'}`)

    const startedAt = t0
    const deadline = startedAt + PROPAGATION_TIMEOUT_MS
    let propagationMs = null
    while (performance.now() < deadline) {
      if (trustManager.registry.isRevoked(tokenId)) {
        propagationMs = roundMs(performance.now() - startedAt)
        break
      }
      await new Promise(resolve => setTimeout(resolve, 2))
    }
    if (propagationMs == null) {
      throw new Error(`revocation not in registry within ${PROPAGATION_TIMEOUT_MS}ms`)
    }

    const after = await trustManager.verify({ chain, claimedSubject: verifier.peerId })
    const passed = after.valid === false && /revoked/.test(after.reason ?? '')

    return {
      id: '16-wan-revocation-delay',
      result: {
        passed,
        reason: passed
          ? 'one public-path GossipSub revocation delay sample; not a loss rate, eclipse, or delivery bound'
          : `after revoke verify valid=${after.valid} reason=${after.reason}`
      },
      metrics: {
        public: true,
        pathRttMs,
        requestRttMs,
        propagationMs,
        pingSamples
      }
    }
  } finally {
    await verifier.libp2p.stop().catch(() => {})
  }
}
