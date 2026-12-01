/**
 * Ed25519 Peer IDs embed the issuer public key. Verification uses that key.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager, publicKeyFromPeerId } from '../src/TrustManager.js'

describe('publicKeyFromPeerId()', () => {
  test('returns the Ed25519 key embedded in an identity multihash', async () => {
    const privateKey = await generateKeyPair('Ed25519')
    const peerId = peerIdFromPrivateKey(privateKey)

    expect(peerId.type).toBe('Ed25519')
    expect(peerId.toMultihash().code).toBe(0x00)

    const resolved = publicKeyFromPeerId(peerId.toString())
    expect(resolved.equals(privateKey.publicKey)).toBe(true)
  })

  test('returns null for a string that is not a Peer ID', () => {
    expect(publicKeyFromPeerId('not-a-peer-id')).toBeNull()
  })
})

describe('TrustManager key resolution', () => {
  test('verifies a token from the embedded issuer key without registerPeer', async () => {
    const issuerKey = await generateKeyPair('Ed25519')
    const issuerPeerId = peerIdFromPrivateKey(issuerKey).toString()
    const subjectKey = await generateKeyPair('Ed25519')
    const subjectPeerId = peerIdFromPrivateKey(subjectKey).toString()
    const manager = new TrustManager({ peerId: issuerPeerId, privateKey: issuerKey, libp2p: null })

    const chain = await manager.issue({
      subjectPeerId,
      action: 'relay:forward',
      delegatable: false
    })
    const result = await manager.verify({ chain, claimedSubject: subjectPeerId })

    expect(result.valid).toBe(true)
  })

  test('does not let a cached key replace the embedded issuer key', async () => {
    const issuerKey = await generateKeyPair('Ed25519')
    const issuerPeerId = peerIdFromPrivateKey(issuerKey).toString()
    const subjectKey = await generateKeyPair('Ed25519')
    const subjectPeerId = peerIdFromPrivateKey(subjectKey).toString()
    const substituted = await generateKeyPair('Ed25519')
    const manager = new TrustManager({ peerId: issuerPeerId, privateKey: issuerKey, libp2p: null })

    const chain = await manager.issue({
      subjectPeerId,
      action: 'relay:forward',
      delegatable: false
    })
    manager.registerPeer(issuerPeerId, substituted.publicKey)
    const result = await manager.verify({ chain, claimedSubject: subjectPeerId })

    expect(result.valid).toBe(true)
  })
})
