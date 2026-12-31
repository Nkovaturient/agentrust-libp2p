/**
 * revocation.js
 * AgentTrust — Revocation Registry and GossipSub broadcast.
 *
 * When a token is revoked:
 *   1. A signed RevocationEvent is created by the original issuer
 *   2. It is broadcast via GossipSub on /agentrust/1.0.0/revocations
 *   3. Every node receiving it adds the tokenId to its local registry
 *   4. All future verifications check the registry first
 *
 * Spec: docs/PROTOCOL_SPEC.md §4
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname } from 'path'
import { canonicalize } from './capability.js'

export const REVOCATION_TOPIC = '/agentrust/1.0.0/revocations'

function loadStoredEvents (storePath) {
  const store = new Map()
  if (!storePath || !existsSync(storePath)) return store

  const text = readFileSync(storePath, 'utf8')
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const event = JSON.parse(trimmed)
      if (event && typeof event.tokenId === 'string' && typeof event.revokedBy === 'string') {
        const key = `${event.tokenId}:${event.revokedBy}`
        if (!store.has(key)) store.set(key, event)
      }
    } catch {
      // Leave a corrupt line in the file and skip it. Revocation is append-only.
    }
  }
  return store
}

function persistEvent (storePath, event) {
  mkdirSync(dirname(storePath), { recursive: true })
  appendFileSync(storePath, `${JSON.stringify(event)}\n`)
}

// ── Revocation Registry ───────────────────────────────────────────────────

/**
 * Create the revocation registry.
 * Without storePath the map lives in process memory.
 * With storePath, record() appends one JSON object per line and the next
 * registry on that path loads those events. First tokenId wins.
 *
 * @param {object} [opts]
 * @param {string} [opts.storePath] — JSONL file of signed RevocationEvents
 */
export function createRevocationRegistry ({ storePath } = {}) {
  const store = loadStoredEvents(storePath)
  const keyOf = (tokenId, signer) => `${tokenId}:${signer}`
  const find = (tokenId, signer) => signer === undefined
    ? [...store.values()].find(event => event.tokenId === tokenId)
    : store.get(keyOf(tokenId, signer))

  return {
    /**
     * Check if a tokenId has been revoked.
     * @param {string} tokenId
     * @returns {boolean}
     */
    isRevoked (tokenId, issuer) {
      return find(tokenId, issuer) !== undefined
    },

    /**
     * Get the revocation event for a tokenId (if any).
     * @param {string} tokenId
     * @returns {object|null}
     */
    getEvent (tokenId, issuer) {
      return find(tokenId, issuer) ?? null
    },

    /**
     * Record a revocation event (after signature verification).
     * @param {object} event — RevocationEvent
     * @returns {boolean} — true if newly added, false if already known
     */
    record (event) {
      if (!event || typeof event.tokenId !== 'string' || typeof event.revokedBy !== 'string') return false
      const key = keyOf(event.tokenId, event.revokedBy)
      if (store.has(key)) return false
      if (storePath) persistEvent(storePath, event)
      store.set(key, event)
      return true
    },

    /**
     * Return all revoked tokenIds (useful for full-state sync).
     * @returns {string[]}
     */
    allRevokedIds () {
      return [...store.values()].map(event => event.tokenId)
    },

    /**
     * Stored events in insertion order, for republish after a partition heals.
     * @returns {object[]}
     */
    allEvents () {
      return [...store.values()]
    },

    /**
     * Return a Set of all revoked tokenIds (passed directly to verifyToken).
     * @returns {Set<string>}
     */
    asSet (chain) {
      if (!chain) return new Set([...store.values()].map(event => event.tokenId))
      // Only a revocation signed by the token's own issuer counts.
      return new Set(
        chain
          .filter(token => store.has(keyOf(token.tokenId, token.issuer)))
          .map(token => token.tokenId)
      )
    },

    size () {
      return store.size
    }
  }
}

// ── RevocationEvent Construction ──────────────────────────────────────────

/**
 * Create and sign a RevocationEvent.
 * Only the original issuer of a token may revoke it.
 *
 * @param {object} opts
 * @param {string}     opts.tokenId       — tokenId to revoke
 * @param {string}     opts.revokerPeerId — must be the original issuer
 * @param {PrivateKey} opts.revokerKey    — Ed25519 private key
 * @param {string}     [opts.reason]      — human-readable reason
 * @returns {object}                       — signed RevocationEvent
 */
export async function createRevocationEvent ({ tokenId, revokerPeerId, revokerKey, reason = '' }) {
  const event = {
    version:   'agentrust/0.1',
    type:      'revocation',
    tokenId,
    revokedBy: revokerPeerId,
    reason,
    timestamp: new Date().toISOString()
  }

  const payload  = new TextEncoder().encode(canonicalize(event))
  const sigBytes = await revokerKey.sign(payload)
  event.signature = Buffer.from(sigBytes).toString('base64url')

  return event
}

/**
 * Verify a RevocationEvent's signature.
 * @param {object}   event      — RevocationEvent including signature
 * @param {Function} getPublicKey — async (peerId: string) => PublicKey
 * @returns {{ valid: boolean, reason: string }}
 */
export async function verifyRevocationEvent (event, getPublicKey) {
  try {
    const publicKey = await getPublicKey(event.revokedBy)
    if (!publicKey) {
      return { valid: false, reason: `Cannot resolve public key for ${event.revokedBy}` }
    }
    const payload  = new TextEncoder().encode(canonicalize(event))
    const sigBytes = Buffer.from(event.signature, 'base64url')
    const ok       = await publicKey.verify(payload, sigBytes)
    return ok
      ? { valid: true, reason: 'ok' }
      : { valid: false, reason: 'Signature verification failed' }
  } catch (err) {
    return { valid: false, reason: `Error: ${err.message}` }
  }
}

// ── GossipSub Integration ─────────────────────────────────────────────────

/**
 * Broadcast a RevocationEvent via GossipSub.
 * @param {object} libp2p   — libp2p node instance
 * @param {object} event    — signed RevocationEvent
 */
export async function broadcastRevocation (libp2p, event) {
  const encoded = new TextEncoder().encode(JSON.stringify(event))
  await libp2p.services.pubsub.publish(REVOCATION_TOPIC, encoded)
}

/**
 * Republish every stored revocation on the same topic.
 * Peers record an event only after verifyRevocationEvent accepts it.
 * GossipSub's message cache is not this sync: a restarted process loads the
 * JSONL file and calls this once the mesh is non-empty.
 *
 * @param {object} libp2p
 * @param {object} registry
 * @returns {number} events published
 */
export async function republishRevocations (libp2p, registry) {
  const events = registry.allEvents()
  for (const event of events) {
    await broadcastRevocation(libp2p, event)
  }
  return events.length
}

/**
 * Subscribe to revocation events on GossipSub.
 * Incoming events are verified and recorded in the local registry.
 *
 * @param {object}   libp2p     — libp2p node instance
 * @param {object}   registry   — RevocationRegistry from createRevocationRegistry()
 * @param {Function} getPublicKey — async (peerId: string) => PublicKey
 * @param {Function} [onRevoke]   — optional callback(event) when a new revocation is recorded
 */
export function subscribeToRevocations (libp2p, registry, getPublicKey, onRevoke) {
  libp2p.services.pubsub.subscribe(REVOCATION_TOPIC)

  libp2p.services.pubsub.addEventListener('message', async (msg) => {
    if (msg.detail.topic !== REVOCATION_TOPIC) return

    let event
    try {
      event = JSON.parse(new TextDecoder().decode(msg.detail.data))
    } catch {
      return // malformed — ignore
    }

    if (event.type !== 'revocation') return

    const { valid } = await verifyRevocationEvent(event, getPublicKey)
    if (!valid) return // invalid signature — ignore

    const isNew = registry.record(event)
    if (isNew && onRevoke) {
      onRevoke(event)
    }
  })
}