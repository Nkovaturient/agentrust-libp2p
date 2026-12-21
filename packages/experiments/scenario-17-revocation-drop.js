/**
 * Scenario 17 — the verifier's only mesh peer receives the revocation and does not relay it.
 * The verifier still accepts the token. Loopback. Not a loss rate. Not scenario 14.
 */

import { measureRevocationDrop } from '@agentrust/node/revocationDrop'

export async function runScenario17 ({ issuer, verifier }) {
  if (!issuer?.peerId || !verifier?.peerId) {
    throw new Error('scenario 17 requires the local mesh')
  }

  const measured = await measureRevocationDrop()
  const passed = measured.dropperReceived === true
    && measured.verifierMeshIsDropper === true
    && measured.issuerInVerifierMesh === false
    && measured.suppressedForwards > 0
    && measured.verifierStillAccepts === true

  return {
    id: '17-revocation-drop',
    result: {
      passed,
      reason: passed
        ? 'the verifier\'s only mesh peer recorded the revocation and did not relay it; verify still accepted the token; loopback, not a loss rate'
        : `received=${measured.dropperReceived} mesh=${measured.verifierMeshIsDropper} issuerInMesh=${measured.issuerInVerifierMesh} forwards=${measured.suppressedForwards} accepted=${measured.verifierStillAccepts}`
    },
    metrics: measured
  }
}
