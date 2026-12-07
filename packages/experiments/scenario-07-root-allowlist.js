/**
 * Scenario 07 — verifier root-issuer allowlist.
 *
 * A valid-signature root on the allowlist verifies; a fresh PeerID root with a
 * valid signature is rejected with `untrusted root issuer`. Default is off so
 * scenarios 01–06 stay unchanged. Not a directory or DHT claim.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'

const REJECTED_REASON = 'untrusted root issuer'

async function ephemeralIssuer () {
  const privateKey = await generateKeyPair('Ed25519')
  const peerId = peerIdFromPrivateKey(privateKey).toString()
  return new TrustManager({ peerId, privateKey, libp2p: null })
}

export async function runScenario07 ({ issuer, delegatee, verifier }) {
  verifier.trustManager.setTrustedRootIssuers([issuer.peerId])

  let allowedAccepted = false
  let untrustedRejected = false
  let rejectedReason = null

  try {
    const allowedChain = await issuer.trustManager.issue({
      subjectPeerId: delegatee.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const allowed = await verifier.trustManager.verify({
      chain: allowedChain,
      claimedSubject: delegatee.peerId
    })
    allowedAccepted = allowed.valid === true

    const stranger = await ephemeralIssuer()
    const strangerChain = await stranger.issue({
      subjectPeerId: delegatee.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    const denied = await verifier.trustManager.verify({
      chain: strangerChain,
      claimedSubject: delegatee.peerId
    })
    untrustedRejected = denied.valid === false && denied.reason === REJECTED_REASON
    rejectedReason = denied.reason
  } finally {
    verifier.trustManager.setTrustedRootIssuers(null)
  }

  const passed = allowedAccepted && untrustedRejected

  return {
    id: '07-root-allowlist',
    result: {
      passed,
      reason: passed
        ? 'allowlisted root accepted; fresh valid-signature root rejected with untrusted root issuer'
        : `allowedAccepted=${allowedAccepted} untrustedRejected=${untrustedRejected} rejectedReason=${rejectedReason}`
    },
    metrics: {
      allowedAccepted,
      untrustedRejected,
      rejectedReason
    }
  }
}
