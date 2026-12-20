/**
 * Opt-in issuance work. SHA-256 of issuer, subject, action, challenge, nonce
 * must have the configured number of leading zero bits.
 */

import { createHash, randomBytes } from 'crypto'

const DEFAULT_CHALLENGE_MS = 30_000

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
 * @returns {string}
 */
export function findWorkNonce ({ issuerPeerId, subjectPeerId, action, challenge, bits }) {
  let n = 0
  while (true) {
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
