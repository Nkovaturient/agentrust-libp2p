/**
 * The middle peer receives the revocation and does not relay it.
 * Loopback. Not a loss rate and not scenario 14.
 */

import { measureRevocationDrop } from '../src/revocationDrop.js'

describe('revocation drop', () => {
  test('a mesh neighbor that received the revocation does not deliver it', async () => {
    const result = await measureRevocationDrop()
    expect(result.dropperReceived).toBe(true)
    expect(result.verifierMeshIsDropper).toBe(true)
    expect(result.issuerInVerifierMesh).toBe(false)
    expect(result.suppressedForwards).toBeGreaterThan(0)
    expect(result.verifierStillAccepts).toBe(true)
  }, 60_000)
})
