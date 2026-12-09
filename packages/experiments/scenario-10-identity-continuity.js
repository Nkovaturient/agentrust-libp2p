/**
 * Scenario 10 — one-step identity continuity.
 *
 * An old token stays verifiable after the subject creates a new Peer ID,
 * because the old Peer ID still embeds the signing key. The new Peer ID can
 * extend that chain only when the old subject signs a peer-rotation and the
 * verifier is shown it. A stranger's signature does not link the step.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'
import { createPeerRotation } from '@agentrust/trust/delegation'

async function freshManager () {
  const privateKey = await generateKeyPair('Ed25519')
  const peerId = peerIdFromPrivateKey(privateKey).toString()
  return new TrustManager({ peerId, privateKey, libp2p: null })
}

export async function runScenario10 ({ issuer, delegatee, verifier, attacker }) {
  const issued = await issuer.trustManager.issue({
    subjectPeerId: delegatee.peerId,
    action: 'relay:forward',
    delegatable: true
  })
  const prior = await verifier.trustManager.verify({
    chain: issued,
    claimedSubject: delegatee.peerId
  })

  const rotated = await freshManager()
  let delegateWithoutRotationRejected = false
  try {
    await rotated.delegate({
      parentChain: issued,
      newSubjectPeerId: verifier.peerId
    })
  } catch (err) {
    delegateWithoutRotationRejected = err?.message === 'Delegator must be the subject of the parent token'
  }

  const rotation = await createPeerRotation({
    previousPeerId: delegatee.peerId,
    previousKey: delegatee.trustManager.privateKey,
    nextPeerId: rotated.peerId
  })
  const extended = await rotated.delegate({
    parentChain: issued,
    newSubjectPeerId: verifier.peerId,
    rotation
  })
  const unproven = await verifier.trustManager.verify({
    chain: extended,
    claimedSubject: verifier.peerId
  })
  const proven = await verifier.trustManager.verify({
    chain: extended,
    claimedSubject: verifier.peerId,
    rotations: [rotation]
  })

  const forged = await createPeerRotation({
    previousPeerId: delegatee.peerId,
    previousKey: attacker.trustManager.privateKey,
    nextPeerId: rotated.peerId
  })
  const forgedResult = await verifier.trustManager.verify({
    chain: extended,
    claimedSubject: verifier.peerId,
    rotations: [forged]
  })

  const priorTokenStillValid = prior.valid === true
  const unprovenSuccessorRejected = unproven.valid === false && /Chain break at index 1/.test(unproven.reason)
  const successorChainValid = proven.valid === true
  const forgedRotationRejected = forgedResult.valid === false

  const passed = priorTokenStillValid
    && delegateWithoutRotationRejected
    && unprovenSuccessorRejected
    && successorChainValid
    && forgedRotationRejected

  return {
    id: '10-identity-continuity',
    result: {
      passed,
      reason: passed
        ? 'old token still verified; the new Peer ID extended the chain only when the old subject signed the rotation'
        : `prior=${priorTokenStillValid} blocked=${delegateWithoutRotationRejected} unproven=${unprovenSuccessorRejected} proven=${successorChainValid} forged=${forgedRotationRejected}`
    },
    metrics: {
      priorTokenStillValid,
      delegateWithoutRotationRejected,
      unprovenSuccessorRejected,
      successorChainValid,
      forgedRotationRejected
    }
  }
}
