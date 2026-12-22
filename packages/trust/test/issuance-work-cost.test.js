/**
 * Issuance work cost: an 18-bit target is a strictly higher bar than the
 * scenario 15 8-bit smoke test. A nonce found at 8 bits does not satisfy
 * 18 bits, and a fresh 18-bit search produces one that does.
 *
 * This file asserts a bit-target relation, not a cost. Measured milliseconds
 * live in scenario 18 (paper §6.18).
 */

import { findWorkNonce, hashMeetsWork } from '../src/work.js'

const BINDING = {
  issuerPeerId: '12D3KooWIssuerCostTest',
  subjectPeerId: '12D3KooWSubjectCostTest',
  action: 'relay:forward',
  challenge: 'cost-test-challenge'
}

describe('issuance work bit target', () => {
  test('an 8-bit nonce fails an 18-bit target and a fresh 18-bit nonce passes', () => {
    const smokeNonce = findWorkNonce({ ...BINDING, bits: 8 })

    expect(smokeNonce).not.toBeNull()
    expect(hashMeetsWork({ ...BINDING, nonce: smokeNonce, bits: 8 })).toBe(true)
    expect(hashMeetsWork({ ...BINDING, nonce: smokeNonce, bits: 18 })).toBe(false)

    const costNonce = findWorkNonce({ ...BINDING, bits: 18 })

    expect(costNonce).not.toBeNull()
    expect(hashMeetsWork({ ...BINDING, nonce: costNonce, bits: 18 })).toBe(true)
  }, 60_000)

  test('an expired deadline returns null and an omitted deadline stays unbounded', () => {
    const expired = findWorkNonce({ ...BINDING, bits: 18, deadline: Date.now() - 1 })
    expect(expired).toBeNull()

    const unbounded = findWorkNonce({ ...BINDING, bits: 8 })
    expect(typeof unbounded).toBe('string')
  }, 60_000)
})
