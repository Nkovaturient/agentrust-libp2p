/**
 * Stake-gated root issuance. Default off. A verifier with a policy accepts a
 * root only while its pinned snapshot shows a live, unslashed, sufficient lock.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'
import { createStakeSource, createStakePolicy, STAKE_REASONS } from '../src/stake.js'

const ACTION = 'relay:forward'

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

function manager (who) {
  return new TrustManager({ peerId: who.peerId, privateKey: who.privateKey, libp2p: null })
}

function policyFor (source, { minUnits = 100, maxAgeMs = 60_000 } = {}) {
  return createStakePolicy({ minUnits, maxAgeMs, snapshot: source.snapshot() })
}

describe('stake-gated issuance', () => {
  test('default off: a root with no lock still verifies', async () => {
    const issuer = await party()
    const subject = await party()
    const verifier = manager(await party())

    const chain = await manager(issuer).issue({ subjectPeerId: subject.peerId, action: ACTION, delegatable: false })
    const result = await verifier.verify({ chain, claimedSubject: subject.peerId })
    expect(result.valid).toBe(true)
  })

  test('policy on: unstaked root, insufficient lock, expired lock, slashed lock, stale snapshot', async () => {
    const issuer = await party()
    const subject = await party()
    const source = createStakeSource()
    const verifier = manager(await party())
    const policy = policyFor(source)
    verifier.setStakeRequirement(policy)

    const chain = await manager(issuer).issue({ subjectPeerId: subject.peerId, action: ACTION, delegatable: false })

    await expect(verifier.verify({ chain, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: false, reason: STAKE_REASONS.missing })

    source.lock({ peerId: issuer.peerId, units: 50, lockUntilMs: Date.now() + 60_000 })
    policy.setSnapshot(source.snapshot())
    await expect(verifier.verify({ chain, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: false, reason: STAKE_REASONS.insufficient })

    source.lock({ peerId: issuer.peerId, units: 100, lockUntilMs: Date.now() - 1 })
    policy.setSnapshot(source.snapshot())
    await expect(verifier.verify({ chain, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: false, reason: STAKE_REASONS.expired })

    source.lock({ peerId: issuer.peerId, units: 100, lockUntilMs: Date.now() + 60_000 })
    policy.setSnapshot(source.snapshot())
    await expect(verifier.verify({ chain, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: true })

    source.slash({ peerId: issuer.peerId })
    policy.setSnapshot(source.snapshot())
    await expect(verifier.verify({ chain, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: false, reason: STAKE_REASONS.slashed })

    const stalePolicy = createStakePolicy({
      minUnits: 100,
      maxAgeMs: 1000,
      snapshot: { sourceRef: 'local', capturedAtMs: Date.now() - 10_000, locks: new Map() }
    })
    const staleVerifier = manager(await party())
    staleVerifier.setStakeRequirement(stalePolicy)
    await expect(staleVerifier.verify({ chain, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: false, reason: STAKE_REASONS.stale })
  })

  test('a slashed root cannot mint, and a descendant chain is rejected after the slash', async () => {
    const root = await party()
    const middle = await party()
    const subject = await party()
    const source = createStakeSource()
    source.lock({ peerId: root.peerId, units: 100, lockUntilMs: Date.now() + 60_000 })

    const rootTm = manager(root)
    const middleTm = manager(middle)
    const verifier = manager(await party())
    const policy = policyFor(source)
    verifier.setStakeRequirement(policy)
    rootTm.setStakeRequirement(policyFor(source))

    const chain = await rootTm.issue({ subjectPeerId: middle.peerId, action: ACTION, delegatable: true })
    const extended = await middleTm.delegate({ parentChain: chain, newSubjectPeerId: subject.peerId })
    await expect(verifier.verify({ chain: extended, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: true })

    source.slash({ peerId: root.peerId })
    const refreshed = source.snapshot()
    policy.setSnapshot(refreshed)
    rootTm.setStakeRequirement(createStakePolicy({ minUnits: 100, snapshot: refreshed }))

    await expect(rootTm.issue({ subjectPeerId: middle.peerId, action: ACTION, delegatable: false }))
      .rejects.toThrow(STAKE_REASONS.issueBlocked)
    await expect(verifier.verify({ chain: extended, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: false, reason: STAKE_REASONS.slashed })
  })

  test('an allowlisted root bypasses the stake gate', async () => {
    const issuer = await party()
    const subject = await party()
    const source = createStakeSource()
    const verifier = manager(await party())
    verifier.setTrustedRootIssuers([issuer.peerId])
    verifier.setStakeRequirement(policyFor(source))

    const chain = await manager(issuer).issue({ subjectPeerId: subject.peerId, action: ACTION, delegatable: false })
    await expect(verifier.verify({ chain, claimedSubject: subject.peerId }))
      .resolves.toMatchObject({ valid: true })
  })
})
