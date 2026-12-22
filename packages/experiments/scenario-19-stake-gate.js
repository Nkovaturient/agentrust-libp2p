/**
 * Scenario 19 — stake-gated root issuance.
 *
 * A verifier that requires a slashable lock refuses a root with no lock, accepts
 * it once a live lock exists in the pinned snapshot, and rejects that root's
 * tokens after the lock expires or is slashed. The lock is an in-process
 * registry standing in for a chain contract (docs/SCENARIO-19-DESIGN.md). No
 * arbiter, no slashing evidence, no economic Sybil claim.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'
import { STAKE_REASONS } from '@agentrust/trust/stake'
import { createLocalStakeRegistry } from './lib/stakeRegistry.js'

const ACTION = 'relay:forward'
const MIN_UNITS = 100
const LOCK_MS = 60_000

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

function manager (who) {
  return new TrustManager({ peerId: who.peerId, privateKey: who.privateKey, libp2p: null })
}

function reasonOf (err) {
  return err?.message ?? String(err)
}

export async function runScenario19 () {
  const root = await party()
  const middle = await party()
  const subject = await party()
  const otherRoot = await party()

  const registry = createLocalStakeRegistry({ minUnits: MIN_UNITS })
  const verifier = manager(await party())
  const rootTm = manager(root)
  const middleTm = manager(middle)
  const otherTm = manager(otherRoot)

  // 1 — policy off baseline: an unstaked root is accepted.
  const baseline = await rootTm.issue({
    subjectPeerId: subject.peerId,
    action: ACTION,
    delegatable: false
  })
  const policyOffAccepted = (await verifier.verify({ chain: baseline, claimedSubject: subject.peerId })).valid === true

  // Policy on from here: verifier, the root, and the second root.
  const policy = registry.policy()
  const rootPolicy = registry.policy()
  const otherPolicy = registry.policy()
  verifier.setStakeRequirement(policy)
  rootTm.setStakeRequirement(rootPolicy)
  otherTm.setStakeRequirement(otherPolicy)

  // 2 — unstaked root is refused.
  const unstakedResult = await verifier.verify({ chain: baseline, claimedSubject: subject.peerId })
  const unstakedRejected = unstakedResult.valid === false && unstakedResult.reason === STAKE_REASONS.missing

  // 3 — a live lock at exactly the minimum is accepted, depth 2.
  registry.source.lock({ peerId: root.peerId, units: MIN_UNITS, lockUntilMs: Date.now() + LOCK_MS })
  registry.refresh(policy)
  registry.refresh(rootPolicy)

  const rootChain = await rootTm.issue({
    subjectPeerId: middle.peerId,
    action: ACTION,
    delegatable: true
  })
  const depth2 = await middleTm.delegate({ parentChain: rootChain, newSubjectPeerId: subject.peerId })
  const stakedAccepted = (await verifier.verify({ chain: depth2, claimedSubject: subject.peerId })).valid === true

  // 4 — an expired lock is refused.
  registry.source.lock({ peerId: root.peerId, units: MIN_UNITS, lockUntilMs: Date.now() - 1 })
  registry.refresh(policy)
  const expiredResult = await verifier.verify({ chain: depth2, claimedSubject: subject.peerId })
  const expiredRejected = expiredResult.valid === false && expiredResult.reason === STAKE_REASONS.expired

  // 5 — a token that verified before the slash is refused after it.
  registry.source.lock({ peerId: root.peerId, units: MIN_UNITS, lockUntilMs: Date.now() + LOCK_MS })
  registry.refresh(policy)
  registry.refresh(rootPolicy)
  const beforeSlash = await verifier.verify({ chain: depth2, claimedSubject: subject.peerId })

  registry.source.slash({ peerId: root.peerId })
  registry.refresh(policy)
  registry.refresh(rootPolicy)
  const slashedResult = await verifier.verify({ chain: depth2, claimedSubject: subject.peerId })
  const slashedExistingRejected = beforeSlash.valid === true
    && slashedResult.valid === false
    && slashedResult.reason === STAKE_REASONS.slashed

  // 6 — the slashed root cannot sign anything new.
  let slashedNewMintRejected = false
  try {
    await rootTm.issue({ subjectPeerId: subject.peerId, action: ACTION, delegatable: false })
  } catch (err) {
    slashedNewMintRejected = reasonOf(err) === STAKE_REASONS.issueBlocked
  }

  // 7 — a descendant chain inherits the root's stake status.
  const slashedDescendantRejected = depth2.length === 2
    && slashedResult.valid === false
    && slashedResult.reason === STAKE_REASONS.slashed

  // 8 — a second, properly staked root still issues and verifies.
  registry.source.lock({ peerId: otherRoot.peerId, units: MIN_UNITS, lockUntilMs: Date.now() + LOCK_MS })
  registry.refresh(policy)
  registry.refresh(otherPolicy)
  const otherChain = await otherTm.issue({
    subjectPeerId: subject.peerId,
    action: ACTION,
    delegatable: false
  })
  const otherStakedRootAccepted = (await verifier.verify({
    chain: otherChain,
    claimedSubject: subject.peerId
  })).valid === true

  const passed = policyOffAccepted
    && unstakedRejected
    && stakedAccepted
    && expiredRejected
    && slashedExistingRejected
    && slashedNewMintRejected
    && slashedDescendantRejected
    && otherStakedRootAccepted

  return {
    id: '19-stake-gate',
    result: {
      passed,
      reason: passed
        ? 'a verifier requiring a slashable lock accepted an unstaked root only with the policy off, refused it as root stake missing once on, accepted it at exactly the minimum lock, refused it after expiry and after a slash, blocked the slashed root from signing, rejected a pre-slash descendant chain, and still accepted a second staked root; the lock is an in-process registry, not a chain, with no arbiter and no slashing evidence'
        : `policyOff=${policyOffAccepted} unstaked=${unstakedRejected}(${unstakedResult.reason}) staked=${stakedAccepted} expired=${expiredRejected}(${expiredResult.reason}) slashedExisting=${slashedExistingRejected}(${slashedResult.reason}) slashedMint=${slashedNewMintRejected} descendant=${slashedDescendantRejected} otherRoot=${otherStakedRootAccepted}`
    },
    metrics: {
      policyOffAccepted,
      unstakedRejected,
      stakedAccepted,
      expiredRejected,
      slashedExistingRejected,
      slashedNewMintRejected,
      slashedDescendantRejected,
      otherStakedRootAccepted,
      minUnits: MIN_UNITS,
      rejectReasons: {
        unstaked: unstakedResult.reason,
        expired: expiredResult.reason,
        slashed: slashedResult.reason
      },
      snapshotSourceRef: policy.sourceRef(),
      maxAgeMs: policy.maxAgeMs
    }
  }
}
