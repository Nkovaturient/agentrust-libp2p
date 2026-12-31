/**
 * Authorization regressions:
 *  - a delegated peer cannot widen its own grant (e.g. to admin:*)
 *  - only the token issuer can revoke a token, and only that revocation counts
 */

import { randomUUID } from 'crypto'
import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'
import {
  createRevocationEvent,
  createRevocationRegistry
} from '../src/revocation.js'
import { verifyChain } from '../src/delegation.js'
import { signToken } from '../src/capability.js'

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  const peerId = peerIdFromPrivateKey(privateKey).toString()
  return { peerId, privateKey }
}

function manager (who) {
  return new TrustManager({ peerId: who.peerId, privateKey: who.privateKey, libp2p: null })
}

describe('authorization boundaries', () => {
  test('a delegated peer cannot forge a child token with a wider action', async () => {
    const root = await party()
    const delegate = await party()
    const chain = await manager(root).issue({
      subjectPeerId: delegate.peerId,
      action: 'relay:forward',
      delegatable: true
    })

    const child = {
      version: 'agentrust/0.1',
      tokenId: randomUUID(),
      issuer: delegate.peerId,
      subject: delegate.peerId,
      action: 'admin:*',
      scope: chain[0].scope,
      issuedAt: new Date().toISOString(),
      expiresAt: chain[0].expiresAt,
      delegatable: false,
      parentTokenId: chain[0].tokenId
    }
    child.signature = await signToken(child, delegate.privateKey)

    const verifier = manager(await party())
    const result = await verifier.verify({ chain: [chain[0], child], claimedSubject: delegate.peerId })
    expect(result.valid).toBe(false)
    expect(result.reason).toMatch(/widens its parent grant/)
  })

  test('only the issuer may revoke its token', async () => {
    const root = await party()
    const attacker = await party()
    const delegate = await party()
    const chain = await manager(root).issue({
      subjectPeerId: delegate.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const tokenId = chain[0].tokenId
    await expect(manager(attacker).revoke({ tokenId })).rejects.toThrow(/only the token issuer/)
    await expect(manager(delegate).revoke({ tokenId })).rejects.toThrow(/only the token issuer/)
  })

  test('a revocation signed by a non-issuer does not invalidate the chain', async () => {
    const root = await party()
    const attacker = await party()
    const delegate = await party()
    const chain = await manager(root).issue({
      subjectPeerId: delegate.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const registry = createRevocationRegistry()
    const forged = await createRevocationEvent({
      tokenId: chain[0].tokenId,
      revokerPeerId: attacker.peerId,
      revokerKey: attacker.privateKey,
      reason: 'forged'
    })
    registry.record(forged)

    const keys = new Map([
      [root.peerId, root.privateKey.publicKey],
      [attacker.peerId, attacker.privateKey.publicKey],
      [delegate.peerId, delegate.privateKey.publicKey]
    ])
    const getKey = async (peerId) => keys.get(peerId) ?? null

    const forgedResult = await verifyChain(chain, delegate.peerId, getKey, registry.asSet(chain))
    expect(forgedResult.valid).toBe(true)

    const real = await createRevocationEvent({
      tokenId: chain[0].tokenId,
      revokerPeerId: root.peerId,
      revokerKey: root.privateKey,
      reason: 'real'
    })
    registry.record(real)
    const realResult = await verifyChain(chain, delegate.peerId, getKey, registry.asSet(chain))
    expect(realResult.valid).toBe(false)
    expect(realResult.reason).toMatch(/revoked/)
  })
})
