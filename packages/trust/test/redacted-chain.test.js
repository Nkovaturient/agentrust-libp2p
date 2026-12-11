/**
 * Hiding an intermediate Peer ID breaks verification.
 * This is not a zero-knowledge proof.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

function manager (who) {
  return new TrustManager({ peerId: who.peerId, privateKey: who.privateKey, libp2p: null })
}

describe('redacted chain', () => {
  test('the full chain verifies and a chain with a hidden intermediate does not', async () => {
    const issuer = await party()
    const middle = await party()
    const tail = await party()
    const root = await manager(issuer).issue({
      subjectPeerId: middle.peerId,
      action: 'relay:forward',
      delegatable: true
    })
    const chain = await manager(middle).delegate({
      parentChain: root,
      newSubjectPeerId: tail.peerId
    })
    const verifier = manager(await party())

    const full = await verifier.verify({ chain, claimedSubject: tail.peerId })
    expect(full.valid).toBe(true)

    const redacted = structuredClone(chain)
    redacted[0].subject = 'hidden'
    redacted[1].issuer = 'hidden'
    const hidden = await verifier.verify({ chain: redacted, claimedSubject: tail.peerId })
    expect(hidden.valid).toBe(false)
    expect(hidden.reason).toMatch(/Invalid signature/)

    const tailOnly = await verifier.verify({ chain: [chain[1]], claimedSubject: tail.peerId })
    expect(tailOnly.valid).toBe(false)
    expect(tailOnly.reason).toMatch(/must be a root token/)
  })
})
