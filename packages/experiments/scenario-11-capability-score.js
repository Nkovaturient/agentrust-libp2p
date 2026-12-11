/**
 * Scenario 11 — local capability score.
 *
 * The verifier scores a subject only after that subject's chain verifies.
 * Repeating the same token does not raise the score. A stranger who presents
 * the delegatee's chain is rejected with `unproven capability`. The score is
 * not published on /agentrust/1.0.0/trust-gossip and does not change verify().
 */

export async function runScenario11 ({ issuer, delegatee, verifier, attacker }) {
  const chain = await issuer.trustManager.issue({
    subjectPeerId: delegatee.peerId,
    action: 'relay:forward',
    delegatable: false
  })

  const provenScore = await verifier.trustManager.observe({
    subjectPeerId: delegatee.peerId,
    chain
  })
  const repeatScore = await verifier.trustManager.observe({
    subjectPeerId: delegatee.peerId,
    chain
  })

  let rejectedReason = null
  try {
    await verifier.trustManager.observe({
      subjectPeerId: attacker.peerId,
      chain
    })
  } catch (err) {
    rejectedReason = err?.message ?? String(err)
  }
  const strangerScore = verifier.trustManager.capabilityScore(attacker.peerId)

  const passed = provenScore === 1
    && repeatScore === 1
    && strangerScore === 0
    && rejectedReason === 'unproven capability'

  return {
    id: '11-capability-score',
    result: {
      passed,
      reason: passed
        ? 'verifier scored the proven subject once and rejected the stranger with unproven capability'
        : `proven=${provenScore} repeat=${repeatScore} stranger=${strangerScore} reason=${rejectedReason}`
    },
    metrics: { provenScore, repeatScore, strangerScore, rejectedReason }
  }
}
