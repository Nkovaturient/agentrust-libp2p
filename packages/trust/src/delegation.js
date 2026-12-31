/**
 * delegation.js
 * AgentTrust — Delegation chain construction and verification.
 *
 * A delegation chain is an ordered array of capability tokens where each
 * token's issuer equals the previous token's subject. Any peer can verify
 * the full chain without contacting the original issuer.
 *
 * Spec: docs/PROTOCOL_SPEC.md §3
 */

import { verifyToken, signToken, verifySignature } from './capability.js'
import { hashMeetsWork } from './work.js'
import { peerIdFromString } from '@libp2p/peer-id'

// Maximum chain depth — keeps verification cost bounded
const MAX_CHAIN_DEPTH = 8

/**
 * Verify a delegation chain.
 *
 * @param {object[]}  chain           — ordered array of tokens (root first)
 * @param {string}    claimedSubject  — PeerID of the peer presenting the chain
 * @param {Function}  getPublicKey    — async (peerId: string) => PublicKey
 * @param {Set}       revocationSet   — set of revoked tokenIds
 * @param {Set|null}  [trustedRoots]  — when set, root issuer must be in this set
 * @param {object[]}  [rotations]     — signed previousPeerId → nextPeerId links
 * @param {number|null} [workBits]    — when set, root token must meet issuance work
 * @returns {{ valid: boolean, reason: string, depth: number }}
 */
export async function verifyChain (chain, claimedSubject, getPublicKey, revocationSet, trustedRoots = null, rotations = [], workBits = null) {
  if (!chain || chain.length === 0) {
    return { valid: false, reason: 'Empty chain', depth: 0 }
  }

  if (chain.length > MAX_CHAIN_DEPTH) {
    return {
      valid:  false,
      reason: `Chain depth ${chain.length} exceeds maximum ${MAX_CHAIN_DEPTH}`,
      depth:  chain.length
    }
  }

  // First token must be a root (no parent)
  if (chain[0].parentTokenId !== null) {
    return { valid: false, reason: 'First token in chain must be a root token (parentTokenId: null)', depth: chain.length }
  }

  for (let i = 0; i < chain.length; i++) {
    const token = chain[i]

    // Each token must individually pass signature + expiry + revocation checks
    const result = await verifyToken(token, getPublicKey, revocationSet)
    if (!result.valid) {
      return { valid: false, reason: `Token at index ${i}: ${result.reason}`, depth: chain.length }
    }

    // After the root signature verifies, optional policy: which Peer ID may be a root.
    if (i === 0 && trustedRoots && !trustedRoots.has(token.issuer)) {
      return { valid: false, reason: 'untrusted root issuer', depth: chain.length }
    }

    // After the root signature verifies, optional issuance-work binding.
    if (i === 0 && workBits != null) {
      const ok = hashMeetsWork({
        issuerPeerId: token.issuer,
        subjectPeerId: token.subject,
        action: token.action,
        challenge: token.workChallenge,
        nonce: token.workNonce,
        bits: workBits
      })
      if (!ok) {
        return { valid: false, reason: 'issuance work invalid', depth: chain.length }
      }
    }

    // Chain linkage: issuer is the previous subject, or a signed successor of that subject.
    if (i > 0 && !await issuerContinues(chain[i - 1].subject, token.issuer, rotations)) {
      return {
        valid:  false,
        reason: `Chain break at index ${i}: expected issuer ${chain[i - 1].subject}, got ${token.issuer}`,
        depth:  chain.length
      }
    }

    // ...and must reference the previous token as its parent
    if (i > 0 && chain[i - 1].tokenId !== token.parentTokenId) {
      return {
        valid:  false,
        reason: `Chain break at index ${i}: expected parentTokenId ${chain[i - 1].tokenId}, got ${token.parentTokenId}`,
        depth:  chain.length
      }
    }

    // A delegated token may narrow the parent grant, never widen it.
    if (i > 0) {
      const parent = chain[i - 1]
      const widened = token.action !== parent.action
        || (token.scope ?? null) !== (parent.scope ?? null)
        || !(Date.parse(token.expiresAt) <= Date.parse(parent.expiresAt))
      if (widened) {
        return {
          valid: false,
          reason: `Token at index ${i} widens its parent grant`,
          depth: chain.length
        }
      }
    }

    // All non-terminal tokens must be delegatable
    if (i < chain.length - 1 && !token.delegatable) {
      return {
        valid:  false,
        reason: `Token at index ${i} is not delegatable but chain continues`,
        depth:  chain.length
      }
    }
  }

  // Final token's subject must match the claiming peer
  const lastToken = chain[chain.length - 1]
  if (lastToken.subject !== claimedSubject) {
    return {
      valid:  false,
      reason: `Chain subject mismatch: expected ${claimedSubject}, got ${lastToken.subject}`,
      depth:  chain.length
    }
  }

  return { valid: true, reason: 'ok', depth: chain.length }
}

async function issuerContinues (previousSubject, issuer, rotations) {
  if (previousSubject === issuer) return true
  for (const event of rotations ?? []) {
    if (event?.previousPeerId !== previousSubject || event?.nextPeerId !== issuer) continue
    if (await verifyPeerRotation(event)) return true
  }
  return false
}

/**
 * Old subject signs that nextPeerId may continue a chain in its place.
 * @param {object} opts
 * @param {string} opts.previousPeerId
 * @param {PrivateKey} opts.previousKey
 * @param {string} opts.nextPeerId
 */
export async function createPeerRotation ({ previousPeerId, previousKey, nextPeerId }) {
  const event = {
    version: 'agentrust/0.1',
    type: 'peer-rotation',
    previousPeerId,
    nextPeerId
  }
  event.signature = await signToken(event, previousKey)
  return event
}

export async function verifyPeerRotation (event) {
  if (!event || event.type !== 'peer-rotation') return false
  if (typeof event.previousPeerId !== 'string' || typeof event.nextPeerId !== 'string') return false
  if (event.previousPeerId === event.nextPeerId) return false
  try {
    const publicKey = peerIdFromString(event.previousPeerId).publicKey
    if (!publicKey) return false
    return await verifySignature(event, publicKey)
  } catch {
    return false
  }
}

/**
 * Build a chain by appending a new delegated token to an existing chain.
 * Convenience function used by delegatee nodes.
 *
 * @param {object[]} existingChain  — the chain received from the previous peer
 * @param {object}   newToken       — the new delegation token to append
 * @returns {object[]}              — new chain with newToken appended
 */
export function extendChain (existingChain, newToken) {
  if (existingChain.length === 0) {
    throw new Error('Cannot extend an empty chain — start with a root token')
  }
  const last = existingChain[existingChain.length - 1]
  if (newToken.parentTokenId !== last.tokenId) {
    throw new Error(`New token parentTokenId (${newToken.parentTokenId}) does not match chain tail (${last.tokenId})`)
  }
  return [...existingChain, newToken]
}

/**
 * Peer IDs a verifier sees when the full chain is presented.
 * Root issuer first, then each new subject. Repeated ids are kept once.
 * @param {object[]} chain
 * @returns {string[]}
 */
export function peerIdsDisclosedByChain (chain) {
  const ids = []
  const seen = new Set()
  for (const token of chain ?? []) {
    for (const peerId of [token?.issuer, token?.subject]) {
      if (typeof peerId === 'string' && !seen.has(peerId)) {
        seen.add(peerId)
        ids.push(peerId)
      }
    }
  }
  return ids
}

/**
 * Summarise a chain for logging / debugging.
 * Returns a concise human-readable representation without exposing raw signatures.
 *
 * @param {object[]} chain
 * @returns {string}
 */
export function summariseChain (chain) {
  if (!chain || chain.length === 0) return '(empty chain)'
  return chain
    .map((t, i) => `[${i}] ${t.issuer.slice(0, 12)}… → ${t.subject.slice(0, 12)}… (${t.action})`)
    .join(' ➜ ')
}