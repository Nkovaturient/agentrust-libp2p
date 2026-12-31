/**
 * Opt-in transitive issuance. Default off.
 * A non-root issuer signs only for a subject that already holds a trusted-root chain.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  const peerId = peerIdFromPrivateKey(privateKey).toString()
  return { peerId, privateKey }
}

function manager (who) {
  return new TrustManager({ peerId: who.peerId, privateKey: who.privateKey, libp2p: null })
}

describe('TrustManager transitive issuance', () => {
  test('non-root rejects a stranger and accepts a subject with a trusted-root chain', async () => {
    const root = await party()
    const cooperative = await party()
    const known = await party()
    const stranger = await party()

    const rootTm = manager(root)
    const coop = manager(cooperative)
    coop.setTransitiveIssuance([root.peerId])

    const prior = await rootTm.issue({
      subjectPeerId: known.peerId,
      action: 'relay:forward',
      delegatable: false
    })

    await expect(coop.issue({
      subjectPeerId: stranger.peerId,
      action: 'relay:forward',
      delegatable: false
    })).rejects.toThrow('subject lacks trusted capability')

    const issued = await coop.issue({
      subjectPeerId: known.peerId,
      action: 'relay:forward',
      delegatable: false,
      priorChain: prior
    })
    expect(issued).toHaveLength(1)
    expect(issued[0].issuer).toBe(cooperative.peerId)
    expect(issued[0].subject).toBe(known.peerId)

    const self = manager(stranger)
    const selfChain = await self.issue({
      subjectPeerId: stranger.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    await expect(coop.issue({
      subjectPeerId: stranger.peerId,
      action: 'relay:forward',
      delegatable: false,
      priorChain: selfChain
    })).rejects.toThrow('subject lacks trusted capability')
  })

  test('non-root cannot widen the action it re-issues', async () => {
    const root = await party()
    const cooperative = await party()
    const known = await party()
    const rootTm = manager(root)
    const coop = manager(cooperative)
    coop.setTransitiveIssuance([root.peerId])
    const prior = await rootTm.issue({
      subjectPeerId: known.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    await expect(coop.issue({
      subjectPeerId: known.peerId,
      action: 'admin:*',
      delegatable: false,
      priorChain: prior
    })).rejects.toThrow('subject lacks trusted capability')
  })

  test('with the policy off, a non-root issuer still issues to a stranger', async () => {
    const cooperative = await party()
    const stranger = await party()
    const coop = manager(cooperative)
    const chain = await coop.issue({
      subjectPeerId: stranger.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    expect(chain[0].tokenId).toBeTruthy()
  })
})
