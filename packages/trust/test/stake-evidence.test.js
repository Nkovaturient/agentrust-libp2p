/**
 * Slashing evidence: one issuer Peer ID signing two valid root tokens for the
 * same subject and action is the only misbehaviour this prototype can prove
 * offline. The envelope binds that pair to a hash an arbiter cannot choose.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'
import { createRevocationEvent } from '../src/revocation.js'
import {
  buildDoubleIssueEvidence,
  verifySlashEvidence,
  canonicalJson,
  evidenceHash,
  EVIDENCE_KIND,
  EVIDENCE_REASONS
} from '../src/stakeEvidence.js'

const ACTION = 'relay:forward'
const knownKeys = new Map()

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  const peerId = peerIdFromPrivateKey(privateKey).toString()
  knownKeys.set(peerId, privateKey.publicKey)
  return { peerId, privateKey }
}

function manager (who) {
  return new TrustManager({ ...who, libp2p: null })
}

const getPublicKey = async (peerId) => knownKeys.get(peerId) ?? null

async function doubleIssue (issuer, subject) {
  const tm = manager(issuer)
  const first = await tm.issue({ subjectPeerId: subject, action: ACTION, delegatable: false })
  const second = await tm.issue({ subjectPeerId: subject, action: ACTION, delegatable: false })
  return [first[0], second[0]]
}

// TrustManager.revoke() publishes on GossipSub, which a headless manager does
// not have. Record the same signed revocation event locally instead.
async function recordRevocation (tm, who, token) {
  const opts = { revokerPeerId: who.peerId, revokerKey: who.privateKey, reason: 'double issue' }
  opts['tokenId'] = token.tokenId
  tm.registry.record(await createRevocationEvent(opts))
}

describe('slashing evidence', () => {
  test('canonical form is stable across key order', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }))
    expect(canonicalJson({ a: [2, { d: 3, c: 4 }] })).toBe('{"a":[2,{"c":4,"d":3}]}')
  })

  test('a double-issue pair verifies and a tampered hash does not', async () => {
    const issuer = await party()
    const subject = await party()
    const tokens = await doubleIssue(issuer, subject.peerId)
    const evidence = buildDoubleIssueEvidence(tokens)

    expect(evidence.kind).toBe(EVIDENCE_KIND)
    expect(evidence.evidenceHash).toMatch(/^0x[0-9a-f]{64}$/)
    await expect(verifySlashEvidence(evidence, tokens, { getPublicKey }))
      .resolves.toMatchObject({ ok: true })

    const tamperedIds = evidence.tokenIds.slice()
    tamperedIds[1] = 'tampered-token-id'
    const tampered = { ...evidence }
    tampered['tokenIds'] = tamperedIds
    await expect(verifySlashEvidence(tampered, tokens, { getPublicKey }))
      .resolves.toMatchObject({ ok: false, reason: EVIDENCE_REASONS.hashMismatch })
  })

  test('identical tokens, a different subject, and a revoked token are refused', async () => {
    const issuer = await party()
    const subject = await party()
    const other = await party()
    const tokens = await doubleIssue(issuer, subject.peerId)

    const sameTwice = buildDoubleIssueEvidence([tokens[0], tokens[0]])
    await expect(verifySlashEvidence(sameTwice, [tokens[0], tokens[0]], { getPublicKey }))
      .resolves.toMatchObject({ ok: false, reason: EVIDENCE_REASONS.identical })

    const stray = await manager(issuer).issue({ subjectPeerId: other.peerId, action: ACTION, delegatable: false })
    const mixed = buildDoubleIssueEvidence([tokens[0], stray[0]])
    await expect(verifySlashEvidence(mixed, [tokens[0], stray[0]], { getPublicKey }))
      .resolves.toMatchObject({ ok: false, reason: EVIDENCE_REASONS.subjectsDiffer })

    const pair = buildDoubleIssueEvidence(tokens)
    const issuerTm = manager(issuer)
    await recordRevocation(issuerTm, issuer, tokens[0])
    await expect(verifySlashEvidence(pair, tokens, { getPublicKey, revocationSet: issuerTm.registry.asSet() }))
      .resolves.toMatchObject({ ok: false, reason: EVIDENCE_REASONS.revoked })
  })

  test('a forged pair fails the signature check', async () => {
    const issuer = await party()
    const subject = await party()
    const tokens = await doubleIssue(issuer, subject.peerId)
    const forged = [{ ...tokens[0], signature: 'AAAA' }, tokens[1]]
    const evidence = buildDoubleIssueEvidence(forged)
    await expect(verifySlashEvidence(evidence, forged, { getPublicKey }))
      .resolves.toMatchObject({ ok: false, reason: EVIDENCE_REASONS.signature })
  })
})
