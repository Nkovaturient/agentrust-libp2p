/**
 * Local capability score. A subject gains a point only after verify accepts their chain.
 * The same token counts once. A mismatched chain does not score.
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

describe('capability score', () => {
  test('a verified subject scores once; a stranger presenting that chain does not', async () => {
    const issuer = await party()
    const subject = await party()
    const stranger = await party()
    const chain = await manager(issuer).issue({
      subjectPeerId: subject.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const observer = manager(await party())

    expect(await observer.observe({ subjectPeerId: subject.peerId, chain })).toBe(1)
    expect(await observer.observe({ subjectPeerId: subject.peerId, chain })).toBe(1)
    expect(observer.capabilityScore(subject.peerId)).toBe(1)

    await expect(observer.observe({
      subjectPeerId: stranger.peerId,
      chain
    })).rejects.toThrow('unproven capability')
    expect(observer.capabilityScore(stranger.peerId)).toBe(0)
  })
})
