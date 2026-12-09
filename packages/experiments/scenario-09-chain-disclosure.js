/**
 * Scenario 09 — chain disclosure.
 *
 * Verification is handed the full chain. Depth d with distinct parties shows
 * d+1 Peer IDs (root issuer plus d subjects). This is not a zero-knowledge proof.
 */

import { peerIdsDisclosedByChain } from '@agentrust/trust/delegation'
import { makeHopAgents, registerKnownPeers } from './lib/agents.js'
import { buildChain } from './lib/chain.js'

const SAMPLES = [1, 8]

export async function runScenario09 ({ issuer, delegatee, verifier }) {
  const hops = await makeHopAgents(6)
  await registerKnownPeers(verifier, [issuer, delegatee, ...hops])

  const samples = []
  for (const depth of SAMPLES) {
    const delegators = depth === 1 ? [] : [delegatee, ...hops.slice(0, depth - 2)]
    const chain = await buildChain({ issuer, delegators, tailPeerId: verifier.peerId })
    const verification = await verifier.trustManager.verify({
      chain,
      claimedSubject: verifier.peerId
    })
    samples.push({
      depth,
      chainLength: chain.length,
      disclosedPeerIds: peerIdsDisclosedByChain(chain).length,
      valid: verification.valid
    })
  }

  const passed = samples.every(sample =>
    sample.valid === true
    && sample.chainLength === sample.depth
    && sample.disclosedPeerIds === sample.depth + 1
  )

  return {
    id: '09-chain-disclosure',
    result: {
      passed,
      reason: passed
        ? 'depths 1 and 8 verified and each disclosed depth+1 distinct Peer IDs; no proof hides the chain'
        : samples.map(sample => `d${sample.depth}=${sample.disclosedPeerIds}`).join(' ')
    },
    metrics: { samples }
  }
}
