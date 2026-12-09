/**
 * A subject key rotation does not erase the old token.
 * The next delegation verifies only when the old subject signed the new Peer ID.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'
import { createPeerRotation } from '../src/delegation.js'

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

function manager (who) {
  return new TrustManager({ peerId: who.peerId, privateKey: who.privateKey, libp2p: null })
}

describe('peer rotation', () => {
  test('old token still verifies; the successor delegates only with a signed rotation', async () => {
    const issuer = await party()
    const subject = await party()
    const rotated = await party()
    const stranger = await party()
    const tail = await party()

    const issued = await manager(issuer).issue({
      subjectPeerId: subject.peerId,
      action: 'relay:forward',
      delegatable: true
    })
    const verifier = manager(await party())
    const prior = await verifier.verify({ chain: issued, claimedSubject: subject.peerId })
    expect(prior.valid).toBe(true)

    await expect(manager(rotated).delegate({
      parentChain: issued,
      newSubjectPeerId: tail.peerId
    })).rejects.toThrow('Delegator must be the subject of the parent token')

    const rotation = await createPeerRotation({
      previousPeerId: subject.peerId,
      previousKey: subject.privateKey,
      nextPeerId: rotated.peerId
    })
    const extended = await manager(rotated).delegate({
      parentChain: issued,
      newSubjectPeerId: tail.peerId,
      rotation
    })

    const without = await verifier.verify({ chain: extended, claimedSubject: tail.peerId })
    expect(without.valid).toBe(false)
    expect(without.reason).toMatch(/Chain break at index 1/)

    const withProof = await verifier.verify({
      chain: extended,
      claimedSubject: tail.peerId,
      rotations: [rotation]
    })
    expect(withProof.valid).toBe(true)

    const forged = await createPeerRotation({
      previousPeerId: subject.peerId,
      previousKey: stranger.privateKey,
      nextPeerId: rotated.peerId
    })
    const forgedVerify = await verifier.verify({
      chain: extended,
      claimedSubject: tail.peerId,
      rotations: [forged]
    })
    expect(forgedVerify.valid).toBe(false)
  })
})
