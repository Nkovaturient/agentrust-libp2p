/**
 * Scenario 14 — verifier stays connected to one peer who is not the issuer.
 *
 * The revoked token still verifies until the issuer joins that mesh and
 * syncRevocations republishes the stored event. Loopback only. Not WAN.
 */

import { measureRevocationEclipse } from '@agentrust/node/revocationEclipse'

export async function runScenario14 ({ issuer, verifier, attacker }) {
  if (!issuer?.peerId || !verifier?.peerId || !attacker?.peerId) {
    throw new Error('scenario 14 requires the local mesh')
  }

  const measured = await measureRevocationEclipse()
  const passed = measured.verifierHadMeshPeer === true
    && measured.issuerInVerifierMesh === false
    && measured.acceptedWhileEclipsed === true
    && measured.published > 0
    && measured.rejectedAfterSync === true

  return {
    id: '14-revocation-eclipse',
    result: {
      passed,
      reason: passed
        ? 'verifier had a mesh peer other than the issuer and still accepted the revoked token; syncRevocations after the issuer joined the mesh made verify reject it; loopback, not WAN'
        : `mesh=${measured.verifierHadMeshPeer} issuerInMesh=${measured.issuerInVerifierMesh} accepted=${measured.acceptedWhileEclipsed} published=${measured.published} rejected=${measured.rejectedAfterSync}`
    },
    metrics: measured
  }
}
