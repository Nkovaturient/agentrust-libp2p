/**
 * Scenario 18 — measured issuance work cost at 18 bits.
 *
 * Scenario 15 keeps its 8-bit smoke test unchanged. This scenario asks what
 * the same SHA-256 search costs at 18 leading zero bits: twenty fresh issuer
 * challenges, each searched until a nonce is found or the 30 s challenge
 * lifetime passes. Completed searches are reported in milliseconds (median,
 * minimum, maximum from lib/timing.js summarize). An expired search is counted
 * in the denominator of 20 and excluded from the timing summary.
 *
 * Nonce search time is a geometric draw, so one call can be far faster or
 * slower than the expected 2^18 hashes. This is measured CPU cost on one
 * machine, not a difficulty wall, not economic Sybil resistance, and not stake.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'
import { findWorkNonce } from '@agentrust/trust/work'
import { summarize } from './lib/timing.js'

const ACTION = 'relay:forward'
const BITS = 18
const CHALLENGE_MS = 30_000
const TRIALS = 20

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

function manager (who) {
  return new TrustManager({ peerId: who.peerId, privateKey: who.privateKey, libp2p: null })
}

export async function runScenario18 () {
  const prevBits = process.env.AGENTRUST_ISSUE_WORK_BITS
  const prevMs = process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS
  process.env.AGENTRUST_ISSUE_WORK_BITS = String(BITS)
  process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = String(CHALLENGE_MS)

  try {
    const issuer = manager(await party())
    const verifier = manager(await party())

    const findMs = []
    let expired = 0

    for (let trial = 0; trial < TRIALS; trial += 1) {
      const subject = (await party()).peerId
      const challenge = issuer.createWorkChallenge()

      const started = performance.now()
      const nonce = findWorkNonce({
        issuerPeerId: issuer.peerId,
        subjectPeerId: subject,
        action: ACTION,
        challenge,
        bits: BITS,
        deadline: Date.now() + CHALLENGE_MS
      })
      const elapsed = Math.round((performance.now() - started) * 1000) / 1000

      if (nonce == null) {
        expired += 1
        continue
      }

      const chain = await issuer.issue({
        subjectPeerId: subject,
        action: ACTION,
        workChallenge: challenge,
        workNonce: nonce,
        delegatable: false
      })
      const verified = await verifier.verify({ chain, claimedSubject: subject })
      if (verified.valid !== true) {
        return {
          id: '18-issuance-cost',
          result: {
            passed: false,
            reason: `trial ${trial + 1} searched ${elapsed} ms and produced a nonce, but verify rejected it (${verified.reason})`
          },
          metrics: {
            workBits: BITS,
            challengeMs: CHALLENGE_MS,
            trials: TRIALS,
            completed: findMs.length,
            expired,
            findMs: findMs.length > 0 ? summarize(findMs) : null
          }
        }
      }

      findMs.push(elapsed)
    }

    const completed = findMs.length
    const summary = completed > 0 ? summarize(findMs) : null
    const passed = completed > 0

    return {
      id: '18-issuance-cost',
      result: {
        passed,
        reason: passed
          ? `${completed} of ${TRIALS} searches found an 18-bit nonce and each verified in one check; ${expired} hit the ${CHALLENGE_MS / 1000}s challenge lifetime; median ${summary.median} ms (min ${summary.min}, max ${summary.max}) on this CPU; higher bits are more work, not economic Sybil resistance or stake`
          : `no search found a nonce inside ${CHALLENGE_MS} ms at ${BITS} bits`
      },
      metrics: {
        workBits: BITS,
        challengeMs: CHALLENGE_MS,
        trials: TRIALS,
        completed,
        expired,
        findMs: summary
      }
    }
  } finally {
    if (prevBits === undefined) delete process.env.AGENTRUST_ISSUE_WORK_BITS
    else process.env.AGENTRUST_ISSUE_WORK_BITS = prevBits
    if (prevMs === undefined) delete process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS
    else process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = prevMs
  }
}
