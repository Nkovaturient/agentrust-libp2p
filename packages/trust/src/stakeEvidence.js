/**
 * stakeEvidence.js
 * AgentTrust — the one slashing evidence kind this prototype can prove offline.
 *
 * Claim: one issuer Peer ID signed two different valid root tokens for the same
 * subject and action. Any verifier can check that with the keys it already has,
 * so the bond can be slashed against a hash every verifier recomputes.
 *
 * The contract binds a slash to `evidenceHash`; it does not judge the evidence.
 * See docs/SCENARIO-21-DESIGN.md.
 */

import { createHash } from 'crypto'
import { verifyToken } from './capability.js'

export const EVIDENCE_KIND = 'double-issue'

export const EVIDENCE_REASONS = {
  hashMismatch: 'evidence hash mismatch',
  identical: 'tokens are identical',
  subjectsDiffer: 'subjects differ',
  issuerDiffer: 'issuers differ',
  actionDiffer: 'actions differ',
  signature: 'signature invalid',
  revoked: 'token revoked',
  shape: 'evidence shape invalid',
  describe: 'evidence does not describe these tokens'
}

/** Deterministic JSON: sorted keys, no whitespace. Two nodes hash the same bytes. */
export function canonicalJson (value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
}

export function evidenceHash (payload) {
  return '0x' + createHash('sha256').update(canonicalJson(payload)).digest('hex')
}

function payloadOf (tokens) {
  return {
    kind: EVIDENCE_KIND,
    issuerPeerId: tokens[0].issuer,
    subjectPeerId: tokens[0].subject,
    action: tokens[0].action,
    tokenIds: tokens.map(t => t.tokenId)
  }
}

/**
 * Build the envelope from two signed root tokens.
 * @param {object[]} tokens — exactly two capability tokens
 * @returns {{ kind: string, issuerPeerId: string, subjectPeerId: string, action: string, tokenIds: string[], evidenceHash: string }}
 */
export function buildDoubleIssueEvidence (tokens) {
  if (!Array.isArray(tokens) || tokens.length !== 2) throw new Error(EVIDENCE_REASONS.shape)
  const payload = payloadOf(tokens)
  return { ...payload, evidenceHash: evidenceHash(payload) }
}

/**
 * Recheck the envelope and both tokens without a chain.
 *
 * @param {object} evidence — output of buildDoubleIssueEvidence()
 * @param {object[]} tokens — the two tokens the evidence refers to
 * @param {object} opts
 * @param {(peerId: string) => Promise<object|null>} opts.getPublicKey
 * @param {Set<string>} [opts.revocationSet]
 * @returns {Promise<{ ok: boolean, reason: string }>}
 */
export async function verifySlashEvidence (evidence, tokens, { getPublicKey, revocationSet = new Set() } = {}) {
  if (!evidence || evidence.kind !== EVIDENCE_KIND) return { ok: false, reason: EVIDENCE_REASONS.shape }
  if (!Array.isArray(tokens) || tokens.length !== 2) return { ok: false, reason: EVIDENCE_REASONS.shape }

  // 1. The envelope must be self-consistent: its own fields must hash to its hash.
  const envelopePayload = {
    kind: evidence.kind,
    issuerPeerId: evidence.issuerPeerId,
    subjectPeerId: evidence.subjectPeerId,
    action: evidence.action
  }
  envelopePayload['tokenIds'] = evidence.tokenIds
  if (evidenceHash(envelopePayload) !== evidence.evidenceHash) {
    return { ok: false, reason: EVIDENCE_REASONS.hashMismatch }
  }

  // 2. The tokens presented must be the ones the envelope names.
  if (canonicalJson(payloadOf(tokens)) !== canonicalJson(envelopePayload)) {
    return { ok: false, reason: EVIDENCE_REASONS.describe }
  }
  if (tokens[0].tokenId === tokens[1].tokenId) return { ok: false, reason: EVIDENCE_REASONS.identical }
  if (tokens[0].subject !== tokens[1].subject) return { ok: false, reason: EVIDENCE_REASONS.subjectsDiffer }
  if (tokens[0].issuer !== tokens[1].issuer) return { ok: false, reason: EVIDENCE_REASONS.issuerDiffer }
  if (tokens[0].action !== tokens[1].action) return { ok: false, reason: EVIDENCE_REASONS.actionDiffer }
  if (tokens[0].parentTokenId !== null || tokens[1].parentTokenId !== null) {
    return { ok: false, reason: EVIDENCE_REASONS.shape }
  }

  for (const token of tokens) {
    const result = await verifyToken(token, getPublicKey, revocationSet)
    if (!result.valid) {
      return { ok: false, reason: /revok/i.test(result.reason) ? EVIDENCE_REASONS.revoked : EVIDENCE_REASONS.signature }
    }
  }

  return { ok: true, reason: 'ok' }
}
