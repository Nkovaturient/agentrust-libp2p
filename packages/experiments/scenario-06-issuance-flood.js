/**
 * Scenario 06 — issuer-local issuance rate limit rejects a flood of fresh PeerIDs.
 *
 * Negative test of an in-process policy only. Not economic Sybil resistance.
 * Not [MEASURED] until a canonical JSON row exists.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'

const LIMIT = 10
const WINDOW_MS = 60_000
const REJECTED_REASON = 'issuance limit exceeded'

async function ephemeralSubjectPeerId () {
  const key = await generateKeyPair('Ed25519')
  return peerIdFromPrivateKey(key).toString()
}

export async function runScenario06 ({ issuer }) {
  const prevLimit = process.env.AGENTRUST_ISSUE_LIMIT
  const prevWindow = process.env.AGENTRUST_ISSUE_WINDOW_MS
  process.env.AGENTRUST_ISSUE_LIMIT = String(LIMIT)
  process.env.AGENTRUST_ISSUE_WINDOW_MS = String(WINDOW_MS)

  let accepted = 0
  let rejected = 0
  let rejectedReason = null

  try {
    for (let i = 0; i < LIMIT; i++) {
      const chain = await issuer.trustManager.issue({
        subjectPeerId: await ephemeralSubjectPeerId(),
        action: 'relay:forward',
        delegatable: false
      })
      if (Array.isArray(chain) && chain.length === 1 && chain[0].tokenId) accepted += 1
    }

    try {
      await issuer.trustManager.issue({
        subjectPeerId: await ephemeralSubjectPeerId(),
        action: 'relay:forward',
        delegatable: false
      })
    } catch (err) {
      rejected = 1
      rejectedReason = err?.message ?? String(err)
    }
  } finally {
    if (prevLimit === undefined) delete process.env.AGENTRUST_ISSUE_LIMIT
    else process.env.AGENTRUST_ISSUE_LIMIT = prevLimit
    if (prevWindow === undefined) delete process.env.AGENTRUST_ISSUE_WINDOW_MS
    else process.env.AGENTRUST_ISSUE_WINDOW_MS = prevWindow
  }

  const passed = accepted === LIMIT
    && rejected === 1
    && rejectedReason === REJECTED_REASON

  return {
    id: '06-issuance-flood',
    result: {
      passed,
      reason: passed
        ? 'issuer accepted exactly the limit then rejected one more with issuance limit exceeded; counter lives in the issuer process and a restart clears it'
        : `accepted=${accepted} rejected=${rejected} rejectedReason=${rejectedReason}`
    },
    metrics: {
      limit: LIMIT,
      accepted,
      rejected,
      rejectedReason
    }
  }
}
