/**
 * Scenario 12 — a chain with a hidden intermediate Peer ID does not verify.
 *
 * The full chain verifies. Replacing the middle Peer ID, or presenting only
 * the tail token, is rejected. There is no zero-knowledge proof in this run.
 */

export async function runScenario12 ({ issuer, delegatee, verifier }) {
  const root = await issuer.trustManager.issue({
    subjectPeerId: delegatee.peerId,
    action: 'relay:forward',
    delegatable: true
  })
  const chain = await delegatee.trustManager.delegate({
    parentChain: root,
    newSubjectPeerId: verifier.peerId
  })

  const full = await verifier.trustManager.verify({
    chain,
    claimedSubject: verifier.peerId
  })

  const redacted = structuredClone(chain)
  redacted[0].subject = 'hidden'
  redacted[1].issuer = 'hidden'
  const hidden = await verifier.trustManager.verify({
    chain: redacted,
    claimedSubject: verifier.peerId
  })

  const tailOnly = await verifier.trustManager.verify({
    chain: [chain[1]],
    claimedSubject: verifier.peerId
  })

  const fullValid = full.valid === true
  const redactedRejected = hidden.valid === false && /Invalid signature/.test(hidden.reason)
  const tailOnlyRejected = tailOnly.valid === false && /must be a root token/.test(tailOnly.reason)
  const passed = fullValid && redactedRejected && tailOnlyRejected

  return {
    id: '12-redacted-chain',
    result: {
      passed,
      reason: passed
        ? 'full chain verified; hiding the intermediate Peer ID and presenting only the tail were both rejected; no zero-knowledge proof was checked'
        : `full=${fullValid} redacted=${hidden.reason} tail=${tailOnly.reason}`
    },
    metrics: {
      fullValid,
      redactedRejected,
      tailOnlyRejected,
      redactedReason: hidden.reason,
      tailOnlyReason: tailOnly.reason
    }
  }
}
