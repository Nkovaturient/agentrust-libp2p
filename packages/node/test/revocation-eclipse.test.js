/**
 * Verifier stays connected, but only to a peer outside the issuer's revocation mesh.
 * This is loopback on one host. It is not a WAN delay.
 */

import { measureRevocationEclipse } from '../src/revocationEclipse.js'

describe('revocation eclipse', () => {
  test('a non-issuer mesh peer does not deliver the revocation', async () => {
    const result = await measureRevocationEclipse()
    expect(result.verifierHadMeshPeer).toBe(true)
    expect(result.issuerInVerifierMesh).toBe(false)
    expect(result.acceptedWhileEclipsed).toBe(true)
    expect(result.published).toBeGreaterThan(0)
    expect(result.rejectedAfterSync).toBe(true)
  }, 90_000)
})
