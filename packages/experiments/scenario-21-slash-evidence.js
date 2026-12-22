/**
 * Scenario 21 — slashing evidence.
 *
 * The only misbehaviour this prototype can prove offline: one issuer Peer ID
 * signed two different valid root tokens for the same subject and action. The
 * bond may be slashed against a hash every verifier recomputes. A slash with no
 * evidence hash is refused by the verifier, so a bare arbiter order is not
 * enough to satisfy the gate.
 *
 * The contract binds the hash; it does not judge the evidence. The dispute
 * window is a contract constant and is not exercised in this local run.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'
import { createStakeSource, createStakePolicy, STAKE_REASONS } from '@agentrust/trust/stake'
import {
  buildDoubleIssueEvidence,
  verifySlashEvidence,
  canonicalJson,
  evidenceHash,
  EVIDENCE_REASONS
} from '@agentrust/trust/stakeEvidence'

const ACTION = 'relay:forward'
const MIN_UNITS = 100
const DISPUTE_WINDOW_SECONDS = 86_400

const knownKeys = new Map()

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  const peerId = peerIdFromPrivateKey(privateKey).toString()
  knownKeys.set(peerId, privateKey.publicKey)
  return { peerId, privateKey }
}

function manager (who) {
  return new TrustManager({ ...who, libp2p: null })
}

function payloadOf (envelope) {
  const payload = {
    kind: envelope.kind,
    issuerPeerId: envelope.issuerPeerId,
    subjectPeerId: envelope.subjectPeerId,
    action: envelope.action
  }
  payload['tokenIds'] = envelope.tokenIds
  return payload
}

export async function runScenario21 () {
  const issuer = await party()
  const subject = await party()
  const verifier = manager(await party())
  const issuerTm = manager(issuer)
  const getPublicKey = async (peerId) => knownKeys.get(peerId) ?? null

  // 1 — the double issue exists: two valid root tokens, same subject and action.
  const first = await issuerTm.issue({ subjectPeerId: subject.peerId, action: ACTION, delegatable: false })
  const second = await issuerTm.issue({ subjectPeerId: subject.peerId, action: ACTION, delegatable: false })
  const tokens = [first[0], second[0]]
  const firstOk = await verifier.verify({ chain: first, claimedSubject: subject.peerId })
  const secondOk = await verifier.verify({ chain: second, claimedSubject: subject.peerId })
  const doubleIssueAccepted = firstOk.valid === true
    && secondOk.valid === true
    && tokens[0].tokenId !== tokens[1].tokenId

  // 2 — an independent recomputation of the hash gives the same bytes.
  const evidence = buildDoubleIssueEvidence(tokens)
  const hashRecomputedEqual = evidenceHash(payloadOf(evidence)) === evidence.evidenceHash

  // 3 — the pair verifies as evidence.
  const accepted = await verifySlashEvidence(evidence, tokens, { getPublicKey })
  const evidenceAccepted = accepted.ok === true

  // 4 — a tampered envelope is refused.
  const tamperedIds = evidence.tokenIds.slice()
  tamperedIds[1] = 'tampered-token-id'
  const tampered = { ...evidence }
  tampered['tokenIds'] = tamperedIds
  const tamperedResult = await verifySlashEvidence(tampered, tokens, { getPublicKey })
  const tamperedRejected = tamperedResult.ok === false
    && tamperedResult.reason === EVIDENCE_REASONS.hashMismatch

  // 5 — the same token twice is not double issuance.
  const sameTwice = buildDoubleIssueEvidence([tokens[0], tokens[0]])
  const identicalResult = await verifySlashEvidence(sameTwice, [tokens[0], tokens[0]], { getPublicKey })
  const identicalRejected = identicalResult.ok === false
    && identicalResult.reason === EVIDENCE_REASONS.identical

  // 6 — a revoked token cannot be the evidence.
  const revokedResult = await verifySlashEvidence(
    buildDoubleIssueEvidence(tokens),
    tokens,
    { getPublicKey, revocationSet: new Set([tokens[0].tokenId]) }
  )
  const revokedRejected = revokedResult.ok === false
    && revokedResult.reason === EVIDENCE_REASONS.revoked

  // 7 — a bond slashed with that evidence rejects the issuer's tokens.
  const source = createStakeSource({ kind: 'local' })
  source.lock({ peerId: issuer.peerId, units: MIN_UNITS, lockUntilMs: Date.now() + 60_000 })
  source.slash({ peerId: issuer.peerId, evidenceHash: evidence.evidenceHash })
  verifier.setStakeRequirement(createStakePolicy({
    minUnits: MIN_UNITS,
    requireEvidence: true,
    snapshot: source.snapshot()
  }))
  const afterEvidence = await verifier.verify({ chain: first, claimedSubject: subject.peerId })
  const slashedAfterEvidence = afterEvidence.valid === false
    && afterEvidence.reason === STAKE_REASONS.slashed

  // 8 — a slash with no evidence hash does not satisfy the gate.
  const bare = createStakeSource({ kind: 'local' })
  bare.lock({ peerId: issuer.peerId, units: MIN_UNITS, lockUntilMs: Date.now() + 60_000 })
  bare.slash({ peerId: issuer.peerId })
  verifier.setStakeRequirement(createStakePolicy({
    minUnits: MIN_UNITS,
    requireEvidence: true,
    snapshot: bare.snapshot()
  }))
  const bareResult = await verifier.verify({ chain: first, claimedSubject: subject.peerId })
  const zeroHashRejected = bareResult.valid === false
    && bareResult.reason === STAKE_REASONS.evidenceMissing

  const passed = doubleIssueAccepted
    && hashRecomputedEqual
    && evidenceAccepted
    && tamperedRejected
    && identicalRejected
    && revokedRejected
    && slashedAfterEvidence
    && zeroHashRejected

  return {
    id: '21-slash-evidence',
    result: {
      passed,
      reason: passed
        ? 'two valid root tokens from one issuer for the same subject and action were accepted, hashed to one evidence envelope by two independent recomputations, and that envelope verified; tampered, identical, and revoked variants were refused; a bond slashed with that evidence rejected the issuer, while a slash with no evidence hash was refused as root stake evidence missing; the contract binds the hash and does not judge it, and the dispute window was not exercised locally'
        : `doubleIssue=${doubleIssueAccepted} hash=${hashRecomputedEqual} accepted=${evidenceAccepted} tampered=${tamperedRejected}(${tamperedResult.reason}) identical=${identicalRejected}(${identicalResult.reason}) revoked=${revokedRejected}(${revokedResult.reason}) slashed=${slashedAfterEvidence} zeroHash=${zeroHashRejected}(${bareResult.reason})`
    },
    metrics: {
      doubleIssueAccepted,
      hashRecomputedEqual,
      evidenceAccepted,
      tamperedRejected,
      identicalRejected,
      revokedRejected,
      slashedAfterEvidence,
      zeroHashRejected,
      evidenceKind: evidence.kind,
      evidenceHash: evidence.evidenceHash,
      disputeWindowSeconds: DISPUTE_WINDOW_SECONDS,
      disputeWindowExercised: false,
      rejectReasons: {
        tampered: tamperedResult.reason,
        identical: identicalResult.reason,
        revoked: revokedResult.reason,
        zeroHash: bareResult.reason
      },
      canonicalSample: canonicalJson({ b: 1, a: 2 })
    }
  }
}
