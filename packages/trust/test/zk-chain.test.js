/**
 * A real o1js proof of a two-signature chain.
 * The intermediate key stays out of the public inputs.
 */

import { Field, PrivateKey } from 'o1js'
import {
  middleKeyHidden,
  proofFromJSON,
  proveHiddenChain,
  verifyHiddenChain
} from '../src/zkChain.js'

const action = Field(1)

async function provePair (root, middle, subject, revoked0 = Field(0)) {
  return proveHiddenChain({
    root,
    middle,
    subject,
    action,
    tokenId0: Field(11),
    tokenId1: Field(22),
    revoked0,
    revoked1: Field(0)
  })
}

describe('hidden chain proof', () => {
  test('the proof verifies without the intermediate key, and a tampered proof does not', async () => {
    const root = PrivateKey.random()
    const middle = PrivateKey.random()
    const subject = PrivateKey.random()
    const { proof } = await provePair(root, middle, subject)

    const accepted = await verifyHiddenChain({
      proof,
      trustedRoots: [root.toPublicKey()],
      subject: subject.toPublicKey(),
      action,
      revoked0: Field(0),
      revoked1: Field(0)
    })
    expect(accepted).toBe(true)
    expect(middleKeyHidden(proof, middle)).toBe(true)
    expect(proof.toJSON().publicInput.includes(subject.toPublicKey().x.toString())).toBe(true)

    const json = proof.toJSON()
    const i = 20
    json.proof = json.proof.slice(0, i) + (json.proof[i] === 'A' ? 'B' : 'A') + json.proof.slice(i + 1)
    let tamperedOk = true
    try {
      const tampered = await proofFromJSON(json)
      tamperedOk = await verifyHiddenChain({
        proof: tampered,
        trustedRoots: [root.toPublicKey()],
        subject: subject.toPublicKey(),
        action,
        revoked0: Field(0),
        revoked1: Field(0)
      })
    } catch {
      tamperedOk = false
    }
    expect(tamperedOk).toBe(false)
  }, 600000)

  test('a revoked token is not proved, and an unlisted root is rejected', async () => {
    const root = PrivateKey.random()
    const middle = PrivateKey.random()
    const subject = PrivateKey.random()

    await expect(provePair(root, middle, subject, Field(11))).rejects.toThrow(/revoked token/)

    const stranger = PrivateKey.random()
    const { proof } = await provePair(stranger, middle, subject)
    const allowed = await verifyHiddenChain({
      proof,
      trustedRoots: [root.toPublicKey()],
      subject: subject.toPublicKey(),
      action,
      revoked0: Field(0),
      revoked1: Field(0)
    })
    expect(allowed).toBe(false)
  }, 600000)
})
