/**
 * Two local nodes, a split, an issuer restart from the JSONL log, then heal.
 * The restart drops GossipSub's message cache so convergence comes from the store.
 */

import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { peerIdFromString } from '@libp2p/peer-id'
import { createNode } from '../src/createNode.js'
import { nodeStatus } from '../src/nodeStatus.js'
import { TrustManager } from '@agentrust/trust'

async function waitFor (predicate, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`condition not met within ${timeoutMs}ms`)
}

async function meshReady (left, right) {
  const a = nodeStatus(left)
  const b = nodeStatus(right)
  return a.connectedPeers.length >= 1
    && b.connectedPeers.length >= 1
    && a.revocationMeshPeers >= 1
    && b.revocationMeshPeers >= 1
}

async function fullySplit (left, right) {
  const a = nodeStatus(left)
  const b = nodeStatus(right)
  return a.connectedPeers.length === 0
    && b.connectedPeers.length === 0
    && a.revocationMeshPeers === 0
    && b.revocationMeshPeers === 0
}

async function hangUpPair (left, right) {
  await left.hangUp(peerIdFromString(right.peerId.toString())).catch(() => {})
  await right.hangUp(peerIdFromString(left.peerId.toString())).catch(() => {})
}

describe('revocation partition heal', () => {
  test('a restarted issuer store converges the verifier after the mesh heals', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentrust-partition-'))
    const storePath = join(dir, 'issuer.jsonl')
    const nodes = []
    const stop = async (node) => {
      if (!node) return
      await node.libp2p.stop().catch(() => {})
    }

    try {
      const issuer = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
      const verifier = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
      nodes.push(issuer, verifier)

      const issuerTrust = new TrustManager({
        peerId: issuer.peerId,
        privateKey: issuer.privateKey,
        libp2p: issuer.libp2p,
        revocationStorePath: storePath
      })
      const verifierTrust = new TrustManager({
        peerId: verifier.peerId,
        privateKey: verifier.privateKey,
        libp2p: verifier.libp2p
      })
      await issuerTrust.start()
      await verifierTrust.start()

      const [issuerAddr] = issuer.libp2p.getMultiaddrs()
      await verifier.libp2p.dial(issuerAddr)
      await waitFor(() => meshReady(issuer.libp2p, verifier.libp2p), 20_000)

      const chain = await issuerTrust.issue({
        subjectPeerId: verifier.peerId,
        action: 'relay:forward',
        delegatable: false
      })
      const tokenId = chain[0].tokenId
      const before = await verifierTrust.verify({ chain, claimedSubject: verifier.peerId })
      expect(before.valid).toBe(true)

      await hangUpPair(issuer.libp2p, verifier.libp2p)
      await waitFor(() => fullySplit(issuer.libp2p, verifier.libp2p), 15_000)

      await issuerTrust.revoke({ tokenId, reason: 'partition' })
      const during = await verifierTrust.verify({ chain, claimedSubject: verifier.peerId })
      expect(verifierTrust.registry.isRevoked(tokenId)).toBe(false)
      expect(during.valid).toBe(true)

      await stop(issuer)
      nodes[0] = null

      const restarted = await createNode({
        listenAddr: '/ip4/127.0.0.1/tcp/0/ws',
        privateKey: issuer.privateKey
      })
      nodes.push(restarted)
      expect(restarted.peerId).toBe(issuer.peerId)

      const restartedTrust = new TrustManager({
        peerId: restarted.peerId,
        privateKey: restarted.privateKey,
        libp2p: restarted.libp2p,
        revocationStorePath: storePath
      })
      expect(restartedTrust.registry.isRevoked(tokenId)).toBe(true)
      await restartedTrust.start()

      const [restartedAddr] = restarted.libp2p.getMultiaddrs()
      await verifier.libp2p.dial(restartedAddr)
      await waitFor(() => meshReady(restarted.libp2p, verifier.libp2p), 20_000)

      const published = await restartedTrust.syncRevocations()
      expect(published).toBeGreaterThan(0)
      await waitFor(() => verifierTrust.registry.isRevoked(tokenId), 8_000)

      const after = await verifierTrust.verify({ chain, claimedSubject: verifier.peerId })
      expect(after.valid).toBe(false)
      expect(after.reason).toMatch(/revoked/)
    } finally {
      await Promise.all(nodes.map(stop))
      rmSync(dir, { recursive: true, force: true })
    }
  }, 90_000)
})
