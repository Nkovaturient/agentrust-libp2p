/**
 * Loopback measurement: the verifier's revocation mesh peer is not the issuer.
 * The issuer's stored revocation arrives only after that mesh includes the issuer
 * and syncRevocations republishes it. This is not a WAN result.
 */

import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { REVOCATION_TOPIC } from '@agentrust/trust/revocation'
import { TrustManager } from '@agentrust/trust'
import { createNode } from './createNode.js'

async function waitFor (predicate, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`condition not met within ${timeoutMs}ms`)
}

function meshPeerIds (libp2p) {
  return libp2p.services.pubsub.getMeshPeers(REVOCATION_TOPIC).map(peerId => peerId.toString())
}

function connectedCount (libp2p) {
  return new Set(libp2p.getConnections().map(connection => connection.remotePeer.toString())).size
}

export async function measureRevocationEclipse () {
  const dir = mkdtempSync(join(tmpdir(), 'agentrust-eclipse-'))
  const storePath = join(dir, 'issuer.jsonl')
  const nodes = []
  const stop = async (node) => {
    if (!node) return
    await node.libp2p.stop().catch(() => {})
  }

  try {
    const issuer = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
    const attacker = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
    const verifier = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
    nodes.push(issuer, attacker, verifier)

    const issuerTrust = new TrustManager({
      peerId: issuer.peerId,
      privateKey: issuer.privateKey,
      libp2p: issuer.libp2p,
      revocationStorePath: storePath
    })
    const attackerTrust = new TrustManager({
      peerId: attacker.peerId,
      privateKey: attacker.privateKey,
      libp2p: attacker.libp2p
    })
    const verifierTrust = new TrustManager({
      peerId: verifier.peerId,
      privateKey: verifier.privateKey,
      libp2p: verifier.libp2p
    })
    await issuerTrust.start()
    await attackerTrust.start()
    await verifierTrust.start()

    const [attackerAddr] = attacker.libp2p.getMultiaddrs()
    await verifier.libp2p.dial(attackerAddr)
    await waitFor(() => {
      const peers = meshPeerIds(verifier.libp2p)
      return peers.length === 1
        && peers[0] === attacker.peerId
        && meshPeerIds(issuer.libp2p).length === 0
    }, 20_000)

    const chain = await issuerTrust.issue({
      subjectPeerId: verifier.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const tokenId = chain[0].tokenId
    const before = await verifierTrust.verify({ chain, claimedSubject: verifier.peerId })
    if (!before.valid) throw new Error(`token did not verify before revoke: ${before.reason}`)

    await issuerTrust.revoke({ tokenId, reason: 'eclipse' })
    await new Promise(resolve => setTimeout(resolve, 1000))

    const during = await verifierTrust.verify({ chain, claimedSubject: verifier.peerId })
    const verifierHadMeshPeer = connectedCount(verifier.libp2p) >= 1 && meshPeerIds(verifier.libp2p).length >= 1
    const issuerInVerifierMesh = meshPeerIds(verifier.libp2p).includes(issuer.peerId)
    const acceptedWhileEclipsed = during.valid === true && verifierTrust.registry.isRevoked(tokenId) === false

    const [issuerAddr] = issuer.libp2p.getMultiaddrs()
    await verifier.libp2p.dial(issuerAddr)
    await waitFor(() => meshPeerIds(verifier.libp2p).includes(issuer.peerId), 20_000)
    const published = await issuerTrust.syncRevocations()
    await waitFor(() => verifierTrust.registry.isRevoked(tokenId), 8_000)
    const after = await verifierTrust.verify({ chain, claimedSubject: verifier.peerId })

    return {
      verifierHadMeshPeer,
      issuerInVerifierMesh,
      acceptedWhileEclipsed,
      published,
      rejectedAfterSync: after.valid === false && /revoked/.test(after.reason ?? '')
    }
  } finally {
    await Promise.all(nodes.map(stop))
    rmSync(dir, { recursive: true, force: true })
  }
}
