/**
 * Scenario 08 — transitive issuance.
 *
 * A trusted root may mint. A cooperative issuer that is not that root refuses
 * a fresh PeerID and a self-signed chain, and accepts a subject that already
 * holds the root's chain. Default is off. Not stake or proof-of-work.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'

const REJECTED_REASON = 'subject lacks trusted capability'

async function ephemeralPeerId () {
  const key = await generateKeyPair('Ed25519')
  return peerIdFromPrivateKey(key).toString()
}

export async function runScenario08 ({ issuer, delegatee, attacker }) {
  attacker.trustManager.setTransitiveIssuance([issuer.peerId])

  let rootBootstrapAccepted = false
  let strangerRejected = false
  let provenSubjectAccepted = false
  let selfSignedRejected = false
  let rejectedReason = null

  try {
    const prior = await issuer.trustManager.issue({
      subjectPeerId: delegatee.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    rootBootstrapAccepted = Array.isArray(prior) && prior.length === 1 && Boolean(prior[0].tokenId)

    const stranger = await ephemeralPeerId()
    try {
      await attacker.trustManager.issue({
        subjectPeerId: stranger,
        action: 'relay:forward',
        delegatable: false
      })
    } catch (err) {
      strangerRejected = err?.message === REJECTED_REASON
      rejectedReason = err?.message ?? String(err)
    }

    const proven = await attacker.trustManager.issue({
      subjectPeerId: delegatee.peerId,
      action: 'relay:forward',
      delegatable: false,
      priorChain: prior
    })
    provenSubjectAccepted = Array.isArray(proven) && proven.length === 1 && proven[0].subject === delegatee.peerId

    const strangerKey = await generateKeyPair('Ed25519')
    const strangerId = peerIdFromPrivateKey(strangerKey).toString()
    const self = new TrustManager({ peerId: strangerId, privateKey: strangerKey, libp2p: null })
    const selfChain = await self.issue({
      subjectPeerId: strangerId,
      action: 'relay:forward',
      delegatable: false
    })
    try {
      await attacker.trustManager.issue({
        subjectPeerId: strangerId,
        action: 'relay:forward',
        delegatable: false,
        priorChain: selfChain
      })
    } catch (err) {
      selfSignedRejected = err?.message === REJECTED_REASON
      rejectedReason = err?.message ?? rejectedReason
    }
  } finally {
    attacker.trustManager.setTransitiveIssuance(null)
  }

  const passed = rootBootstrapAccepted
    && strangerRejected
    && provenSubjectAccepted
    && selfSignedRejected
    && rejectedReason === REJECTED_REASON

  return {
    id: '08-transitive-issuance',
    result: {
      passed,
      reason: passed
        ? 'trusted root minted; non-root rejected a stranger and a self-signed chain with subject lacks trusted capability, and issued to a subject that already held the root chain'
        : `root=${rootBootstrapAccepted} stranger=${strangerRejected} proven=${provenSubjectAccepted} selfSigned=${selfSignedRejected} reason=${rejectedReason}`
    },
    metrics: {
      rootBootstrapAccepted,
      strangerRejected,
      provenSubjectAccepted,
      selfSignedRejected,
      rejectedReason
    }
  }
}
