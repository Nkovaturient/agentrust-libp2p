/**
 * Loopback measurement: the verifier's only mesh peer receives the revocation
 * and does not relay it. The verifier still accepts the token.
 * This is not a loss rate and not scenario 14.
 */

import { REVOCATION_TOPIC } from '@agentrust/trust/revocation'
import { TrustManager } from '@agentrust/trust'
import { createNode } from './createNode.js'

const RELAY_QUIET_MS = 3000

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

/**
 * Count relay attempts and do not send them on.
 * The local subscription still records the message.
 * @param {object} libp2p
 */
function suppressRelay (libp2p) {
  const pubsub = libp2p.services.pubsub
  let suppressedForwards = 0
  pubsub.forwardMessage = () => {
    suppressedForwards += 1
  }
  pubsub.handleIWant = () => []
  return {
    suppressedForwards: () => suppressedForwards
  }
}

export async function measureRevocationDrop () {
  const nodes = []
  const stop = async (node) => {
    if (!node) return
    await node.libp2p.stop().catch(() => {})
  }

  try {
    const issuer = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
    const dropper = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
    const verifier = await createNode({ listenAddr: '/ip4/127.0.0.1/tcp/0/ws' })
    nodes.push(issuer, dropper, verifier)
    const relay = suppressRelay(dropper.libp2p)

    const issuerTrust = new TrustManager({
      peerId: issuer.peerId,
      privateKey: issuer.privateKey,
      libp2p: issuer.libp2p
    })
    const dropperTrust = new TrustManager({
      peerId: dropper.peerId,
      privateKey: dropper.privateKey,
      libp2p: dropper.libp2p
    })
    const verifierTrust = new TrustManager({
      peerId: verifier.peerId,
      privateKey: verifier.privateKey,
      libp2p: verifier.libp2p
    })
    await issuerTrust.start()
    await dropperTrust.start()
    await verifierTrust.start()
    // This peer recorded the event. It does not republish it on connect.
    dropperTrust.syncRevocations = async () => 0

    const [issuerAddr] = issuer.libp2p.getMultiaddrs()
    const [dropperAddr] = dropper.libp2p.getMultiaddrs()
    await dropper.libp2p.dial(issuerAddr)
    await verifier.libp2p.dial(dropperAddr)

    await waitFor(() => {
      const verifierMesh = meshPeerIds(verifier.libp2p)
      const dropperMesh = meshPeerIds(dropper.libp2p)
      return verifierMesh.length === 1
        && verifierMesh[0] === dropper.peerId
        && !verifierMesh.includes(issuer.peerId)
        && dropperMesh.includes(issuer.peerId)
    }, 20_000)

    const chain = await issuerTrust.issue({
      subjectPeerId: verifier.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const tokenId = chain[0].tokenId
    const before = await verifierTrust.verify({ chain, claimedSubject: verifier.peerId })
    if (!before.valid) throw new Error(`token did not verify before revoke: ${before.reason}`)

    await issuerTrust.revoke({ tokenId, reason: 'drop' })
    await waitFor(() => dropperTrust.registry.isRevoked(tokenId), 8_000)
    await new Promise(resolve => setTimeout(resolve, RELAY_QUIET_MS))

    const after = await verifierTrust.verify({ chain, claimedSubject: verifier.peerId })
    const verifierMesh = meshPeerIds(verifier.libp2p)

    return {
      dropperReceived: dropperTrust.registry.isRevoked(tokenId) === true,
      verifierMeshIsDropper: verifierMesh.length === 1 && verifierMesh[0] === dropper.peerId,
      issuerInVerifierMesh: verifierMesh.includes(issuer.peerId),
      suppressedForwards: relay.suppressedForwards(),
      verifierStillAccepts: after.valid === true && verifierTrust.registry.isRevoked(tokenId) === false
    }
  } finally {
    await Promise.all(nodes.map(stop))
  }
}
