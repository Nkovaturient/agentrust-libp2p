/**
 * Opt-in root-issuer allowlist. Default off; when set, only listed roots verify.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  const peerId = peerIdFromPrivateKey(privateKey).toString()
  return { peerId, privateKey }
}

describe('TrustManager root-issuer allowlist', () => {
  test('accepts an allowlisted root and rejects a fresh valid-signature root', async () => {
    const trusted = await party()
    const stranger = await party()
    const subject = await party()

    const verifier = new TrustManager({
      peerId: (await party()).peerId,
      privateKey: (await party()).privateKey,
      libp2p: null
    })
    verifier.setTrustedRootIssuers([trusted.peerId])

    const trustedIssuer = new TrustManager({
      peerId: trusted.peerId,
      privateKey: trusted.privateKey,
      libp2p: null
    })
    const trustedChain = await trustedIssuer.issue({
      subjectPeerId: subject.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const allowed = await verifier.verify({
      chain: trustedChain,
      claimedSubject: subject.peerId
    })
    expect(allowed.valid).toBe(true)

    const strangerIssuer = new TrustManager({
      peerId: stranger.peerId,
      privateKey: stranger.privateKey,
      libp2p: null
    })
    const strangerChain = await strangerIssuer.issue({
      subjectPeerId: subject.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const denied = await verifier.verify({
      chain: strangerChain,
      claimedSubject: subject.peerId
    })
    expect(denied.valid).toBe(false)
    expect(denied.reason).toBe('untrusted root issuer')
  })

  test('without an allowlist, a valid stranger root still verifies', async () => {
    const stranger = await party()
    const subject = await party()
    const verifier = new TrustManager({
      peerId: (await party()).peerId,
      privateKey: (await party()).privateKey,
      libp2p: null
    })
    const issuer = new TrustManager({
      peerId: stranger.peerId,
      privateKey: stranger.privateKey,
      libp2p: null
    })
    const chain = await issuer.issue({
      subjectPeerId: subject.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const result = await verifier.verify({ chain, claimedSubject: subject.peerId })
    expect(result.valid).toBe(true)
  })
})
