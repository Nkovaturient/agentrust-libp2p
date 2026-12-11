/**
 * Scenario 13 — o1js proof of a two-signature chain.
 *
 * The intermediate public key is a private input and is absent from the proof.
 * These keys are Pasta-curve keys, not libp2p Ed25519 Peer IDs.
 */

import { Field, PrivateKey } from 'o1js'
import { middleKeyHidden, proofFromJSON, proveHiddenChain, verifyHiddenChain } from '@agentrust/trust/zk'

const action = Field(1)
const tokenId0 = Field(11)
const tokenId1 = Field(22)
const none = Field(0)

async function hiddenProof ({ root, middle, subject, revoked0 }) {
  return proveHiddenChain({
    root,
    middle,
    subject,
    action,
    tokenId0,
    tokenId1,
    revoked0,
    revoked1: none
  })
}

export async function runScenario13 ({ issuer, delegatee, verifier, attacker }) {
  if (!issuer?.peerId || !delegatee?.peerId || !verifier?.peerId || !attacker?.peerId) {
    throw new Error('scenario 13 requires the local mesh')
  }

  const root = PrivateKey.random()
  const middle = PrivateKey.random()
  const subject = PrivateKey.random()
  const stranger = PrivateKey.random()
  const { proof } = await hiddenProof({ root, middle, subject, revoked0: none })

  const validAccepted = await verifyHiddenChain({
    proof,
    trustedRoots: [root.toPublicKey()],
    subject: subject.toPublicKey(),
    action,
    revoked0: none,
    revoked1: none
  })
  const middleHidden = middleKeyHidden(proof, middle)
  const publicInput = proof.toJSON().publicInput
  const subjectDisclosed = publicInput.includes(subject.toPublicKey().x.toString())
  const rootDisclosed = publicInput.includes(root.toPublicKey().x.toString())

  let revokedRejected = false
  try {
    await hiddenProof({ root, middle, subject, revoked0: tokenId0 })
  } catch (err) {
    revokedRejected = /revoked token/.test(err?.message ?? String(err))
  }

  const strangerProof = await hiddenProof({ root: stranger, middle, subject, revoked0: none })
  const untrustedRootRejected = await verifyHiddenChain({
    proof: strangerProof.proof,
    trustedRoots: [root.toPublicKey()],
    subject: subject.toPublicKey(),
    action,
    revoked0: none,
    revoked1: none
  }) === false

  const json = proof.toJSON()
  const i = 20
  json.proof = json.proof.slice(0, i) + (json.proof[i] === 'A' ? 'B' : 'A') + json.proof.slice(i + 1)
  let tamperedRejected = false
  try {
    const tampered = await proofFromJSON(json)
    tamperedRejected = await verifyHiddenChain({
      proof: tampered,
      trustedRoots: [root.toPublicKey()],
      subject: subject.toPublicKey(),
      action,
      revoked0: none,
      revoked1: none
    }) === false
  } catch {
    tamperedRejected = true
  }

  const passed = validAccepted === true
    && middleHidden === true
    && subjectDisclosed === true
    && rootDisclosed === true
    && revokedRejected === true
    && untrustedRootRejected === true
    && tamperedRejected === true

  return {
    id: '13-zk-chain',
    result: {
      passed,
      reason: passed
        ? 'o1js accepted a two-signature chain, hid the intermediate key, and rejected a revoked token, an unlisted root, and a tampered proof'
        : `valid=${validAccepted} hidden=${middleHidden} subject=${subjectDisclosed} root=${rootDisclosed} revoked=${revokedRejected} untrusted=${untrustedRootRejected} tampered=${tamperedRejected}`
    },
    metrics: {
      validAccepted,
      middleHidden,
      subjectDisclosed,
      rootDisclosed,
      revokedRejected,
      untrustedRootRejected,
      tamperedRejected
    }
  }
}
