/**
 * A presented chain discloses every issuer and subject Peer ID on it.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { issueCapability, delegateCapability } from '../src/capability.js'
import { peerIdsDisclosedByChain } from '../src/delegation.js'

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { privateKey, peerId: peerIdFromPrivateKey(privateKey).toString() }
}

describe('peerIdsDisclosedByChain()', () => {
  test('a chain of depth d discloses d+1 distinct Peer IDs', async () => {
    const parties = await Promise.all([party(), party(), party()])
    const root = await issueCapability({
      issuerPeerId: parties[0].peerId,
      issuerKey: parties[0].privateKey,
      subjectPeerId: parties[1].peerId,
      action: 'relay:forward',
      delegatable: true
    })
    const child = await delegateCapability({
      parentToken: root,
      delegatorPeerId: parties[1].peerId,
      delegatorKey: parties[1].privateKey,
      newSubjectPeerId: parties[2].peerId,
      delegatable: false
    })

    expect(peerIdsDisclosedByChain([root])).toEqual([parties[0].peerId, parties[1].peerId])
    expect(peerIdsDisclosedByChain([root, child])).toEqual([
      parties[0].peerId,
      parties[1].peerId,
      parties[2].peerId
    ])
  })
})
