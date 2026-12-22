/**
 * Opt-in issuance work. SHA-256 of issuer, subject, action, challenge, nonce
 * must have the configured number of leading zero bits.
 */

import { createHash, randomBytes } from 'crypto'

const DEFAULT_CHALLENGE_MS = 30_000
// Read the clock once every 1024 nonce attempts while a deadline is set.
const CHECK_EVERY_MASK = 1023

/**
 * @returns {number|null} leading zero bits, or null when the policy is off
 */
export function readIssueWorkBits () {
  const raw = process.env.AGENTRUST_ISSUE_WORK_BITS
  if (raw === undefined || raw === '') return null
  const bits = Number(raw)
  if (!Number.isFinite(bits) || bits <= 0) return null
  return Math.floor(bits)
}

/**
 * @returns {number} challenge lifetime in ms
 */
export function readIssueWorkChallengeMs () {
  const raw = process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS
  if (raw === undefined || raw === '') return DEFAULT_CHALLENGE_MS
  const ms = Number(raw)
  if (!Number.isFinite(ms) || ms <= 0) return DEFAULT_CHALLENGE_MS
  return Math.floor(ms)
}

export function workPreimage ({ issuerPeerId, subjectPeerId, action, challenge, nonce }) {
  return `${issuerPeerId}:${subjectPeerId}:${action}:${challenge}:${nonce}`
}

function leadingZeroBits (digest) {
  let bits = 0
  for (const byte of digest) {
    if (byte === 0) {
      bits += 8
      continue
    }
    let mask = 0x80
    while (mask !== 0 && (byte & mask) === 0) {
      bits += 1
      mask >>= 1
    }
    break
  }
  return bits
}

export function hashMeetsWork ({ issuerPeerId, subjectPeerId, action, challenge, nonce, bits }) {
  if (typeof nonce !== 'string' || nonce.length === 0) return false
  if (typeof challenge !== 'string' || challenge.length === 0) return false
  if (!Number.isFinite(bits) || bits <= 0) return false
  const digest = createHash('sha256')
    .update(workPreimage({ issuerPeerId, subjectPeerId, action, challenge, nonce }))
    .digest()
  return leadingZeroBits(digest) >= bits
}

/**
 * Search for a nonce that meets the bit target. The caller supplies the challenge.
 *
 * `deadline` is an optional `Date.now()` epoch-ms bound. When it is omitted the
 * search stays unbounded. When it passes before a nonce is found, return null.
 * The clock is read every CHECK_EVERY iterations so the loop stays hash-bound.
 *
 * @param {object} opts
 * @param {number} [opts.deadline]
 * @returns {string|null}
 */
export function findWorkNonce ({ issuerPeerId, subjectPeerId, action, challenge, bits, deadline }) {
  const bounded = Number.isFinite(deadline)
  let n = 0
  while (true) {
    if (bounded && (n & CHECK_EVERY_MASK) === 0 && Date.now() >= deadline) return null
    const nonce = n.toString(16)
    if (hashMeetsWork({ issuerPeerId, subjectPeerId, action, challenge, nonce, bits })) {
      return nonce
    }
    n += 1
  }
}

export function randomWorkChallenge () {
  return randomBytes(16).toString('hex')
}
