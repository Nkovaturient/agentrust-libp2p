/**
 * TrustManager.js
 * AgentTrust — Unified trust management facade.
 *
 * Each libp2p node instantiates one TrustManager.
 * It wraps capability issuance, delegation chain verification,
 * and revocation into a single, clean API.
 *
 * Usage:
 *   const tm = new TrustManager({ peerId, privateKey, libp2p })
 *   await tm.start()
 *
 *   const token = await tm.issue({ subject, action })
 *   const chain = await tm.delegate({ parentChain, newSubject })
 *   const { valid } = await tm.verify({ chain, claimedSubject })
 *   await tm.revoke({ tokenId })
 */

import {
    issueCapability,
    delegateCapability,
    verifyToken
  } from './capability.js'

  import { verifyChain, extendChain, summariseChain, verifyPeerRotation } from './delegation.js'
  import { peerIdFromString } from '@libp2p/peer-id'
  import {
    createRevocationRegistry,
    createRevocationEvent,
    broadcastRevocation,
    republishRevocations,
    subscribeToRevocations,
    REVOCATION_TOPIC
  } from './revocation.js'
  import {
    hashMeetsWork,
    randomWorkChallenge,
    readIssueWorkBits,
    readIssueWorkChallengeMs
  } from './work.js'

  const REVOCATION_SYNC_DELAYS_MS = [0, 500, 1500, 3000]
  const DEFAULT_ISSUE_WINDOW_MS = 60_000

  /**
   * Ed25519 and secp256k1 Peer IDs embed the public key (identity multihash).
   * RSA Peer IDs do not. Returns null when the string is not a Peer ID or
   * the key is not embedded.
   * @param {string} peerId
   */
  export function publicKeyFromPeerId (peerId) {
    try {
      const id = peerIdFromString(peerId)
      return id.publicKey ?? null
    } catch {
      return null
    }
  }

  /**
   * Opt-in issuer-local issue rate limit from env.
   * Unset / empty / non-positive AGENTRUST_ISSUE_LIMIT means unlimited.
   * @returns {{ limit: number, windowMs: number } | null}
   */
  function readIssueLimitConfig () {
    const raw = process.env.AGENTRUST_ISSUE_LIMIT
    if (raw === undefined || raw === '') return null
    const limit = Number(raw)
    if (!Number.isFinite(limit) || limit <= 0) return null
    const windowRaw = process.env.AGENTRUST_ISSUE_WINDOW_MS
    const windowMs = windowRaw === undefined || windowRaw === ''
      ? DEFAULT_ISSUE_WINDOW_MS
      : Number(windowRaw)
    if (!Number.isFinite(windowMs) || windowMs <= 0) return null
    return { limit, windowMs }
  }

  export class TrustManager {
    /**
     * @param {object} opts
     * @param {string}     opts.peerId      — string PeerID of this node
     * @param {PrivateKey} opts.privateKey  — Ed25519 private key of this node
     * @param {object}     opts.libp2p     — libp2p node instance
     * @param {string}     [opts.revocationStorePath] — JSONL revocation log
     */
    constructor ({ peerId, privateKey, libp2p, revocationStorePath }) {
      this.peerId     = peerId
      this.privateKey = privateKey
      this.libp2p     = libp2p
      this.registry   = createRevocationRegistry({ storePath: revocationStorePath })

      // Fallback only when the Peer ID does not embed a public key.
      // An embedded Ed25519 key is not overridden from this map.
      this._publicKeys = new Map()
      // Timestamps of successful issue() calls in this process (sliding window).
      this._issueTimes = []
      // Opt-in root allowlist. null = any valid-signature root is accepted.
      this._trustedRootIssuers = null
      // Opt-in transitive issuance. null = issue() does not require a prior chain.
      this._transitiveRoots = null
      // subject Peer ID → tokenIds this process has verified for that subject.
      this._capabilityScores = new Map()
      // challenge string → expiry ms for opt-in issuance work
      this._workChallenges = new Map()
      // Opt-in stake gate. null = roots are accepted without a lock.
      this._stakePolicy = null
      // tokenIds this node issued, so only the issuer may revoke them.
      this._issuedTokenIds = new Set()
    }

    /**
     * Opt-in stake gate (scenario 19). A root that is not allowlisted must hold
     * a live lock in the pinned snapshot, and this node must hold one before it
     * signs anything. Pass null to disable (default).
     * @param {object|null} policy — output of createStakePolicy()
     */
    setStakeRequirement (policy) {
      this._stakePolicy = policy ?? null
    }

    /**
     * Hand out a short-lived challenge for issuance work.
     * Only meaningful when AGENTRUST_ISSUE_WORK_BITS is set.
     * @returns {string}
     */
    createWorkChallenge () {
      this._purgeWorkChallenges()
      const challenge = randomWorkChallenge()
      this._workChallenges.set(challenge, Date.now() + readIssueWorkChallengeMs())
      return challenge
    }

    _purgeWorkChallenges (now = Date.now()) {
      for (const [challenge, expiresAt] of this._workChallenges) {
        if (expiresAt <= now) this._workChallenges.delete(challenge)
      }
    }

    _acceptWorkChallenge (challenge) {
      this._purgeWorkChallenges()
      if (typeof challenge !== 'string' || challenge.length === 0) return false
      return this._workChallenges.has(challenge)
    }

    _consumeWorkChallenge (challenge) {
      this._workChallenges.delete(challenge)
    }

    // ── Lifecycle ──────────────────────────────────────────────────────────

    /**
     * Start the TrustManager: subscribe to revocation broadcasts.
     */
    async start () {
      subscribeToRevocations(
        this.libp2p,
        this.registry,
        (peerId) => this._resolvePublicKey(peerId),
        (event) => {
          console.log(`[TrustManager:${this._shortId()}] Revocation received: ${event.tokenId} (by ${event.revokedBy.slice(0, 12)}…)`)
        }
      )
      console.log(`[TrustManager:${this._shortId()}] Started. Subscribed to revocations.`)
      this.libp2p.addEventListener('connection:open', () => {
        this._scheduleRevocationSync()
      })
    }

    _scheduleRevocationSync () {
      for (const delayMs of REVOCATION_SYNC_DELAYS_MS) {
        const timer = setTimeout(() => {
          this.syncRevocations().catch(() => {})
        }, delayMs)
        timer.unref?.()
      }
    }

    /**
     * Republish stored revocations once the revocation mesh has a peer.
     * No-op when the mesh is empty. Does not measure propagation time.
     * @returns {Promise<number>}
     */
    async syncRevocations () {
      const pubsub = this.libp2p?.services?.pubsub
      if (!pubsub || pubsub.getMeshPeers(REVOCATION_TOPIC).length === 0) return 0
      return republishRevocations(this.libp2p, this.registry)
    }

    // ── Public Key Resolution ──────────────────────────────────────────────

    /**
     * Cache a public key for a Peer ID that does not embed one.
     * Ed25519 verification uses the key inside the Peer ID, not this cache.
     * @param {string}    peerId
     * @param {PublicKey} publicKey
     */
    registerPeer (peerId, publicKey) {
      this._publicKeys.set(peerId, publicKey)
    }

    /**
     * Opt-in root-issuer allowlist for verify().
     * Pass peer ID strings to enforce; pass null/undefined to disable (default).
     * Finding an Ed25519 key in a Peer ID is not the same as trusting that peer as a root.
     * @param {Iterable<string>|null|undefined} peerIds
     */
    setTrustedRootIssuers (peerIds) {
      if (peerIds == null) {
        this._trustedRootIssuers = null
        return
      }
      this._trustedRootIssuers = new Set(peerIds)
    }

    /**
     * Opt-in: a non-root issuer signs only for a subject that already holds
     * a chain whose root is in peerIds. This issuer may mint freely when its
     * own Peer ID is in that set. Pass null to disable (default).
     * @param {Iterable<string>|null|undefined} peerIds
     */
    setTransitiveIssuance (peerIds) {
      if (peerIds == null) {
        this._transitiveRoots = null
        return
      }
      this._transitiveRoots = new Set(peerIds)
    }

    async _assertTransitiveSubject (subjectPeerId, priorChain, action, scope) {
      if (!this._transitiveRoots || this._transitiveRoots.has(this.peerId)) return
      if (!priorChain) throw new Error('subject lacks trusted capability')
      const result = await verifyChain(
        priorChain,
        subjectPeerId,
        (peerId) => this._resolvePublicKey(peerId),
        this.registry.asSet(priorChain),
        this._transitiveRoots
      )
      if (!result.valid) throw new Error('subject lacks trusted capability')
      // A non-root issuer may only re-issue the capability the subject
      // already holds, never widen its action or scope.
      const held = priorChain[priorChain.length - 1]
      if (held.action !== action || (held.scope ?? null) !== (scope ?? null)) {
        throw new Error('subject lacks trusted capability')
      }
    }

    async _resolvePublicKey (peerId) {
      const embedded = publicKeyFromPeerId(peerId)
      if (embedded) return embedded
      return this._publicKeys.get(peerId) ?? null
    }

    // ── Capability Issuance ────────────────────────────────────────────────

    /**
     * Issue a root capability token to a subject peer.
     * When AGENTRUST_ISSUE_LIMIT is set, successful issues in a sliding
     * window (AGENTRUST_ISSUE_WINDOW_MS, default 60000) are capped. Over
     * the limit throws before a token is signed. Default is unlimited.
     * When setTransitiveIssuance is on and this issuer is not a listed root,
     * priorChain must verify for subjectPeerId under that root set, or
     * issue throws `subject lacks trusted capability` before signing.
     * @param {object} opts — see issueCapability() in capability.js
     * @param {object[]} [opts.priorChain]
     * @param {string} [opts.workNonce]
     * @param {string} [opts.workChallenge]
     * @returns {object[]}  — a chain containing just this root token
     */
    async issue ({ subjectPeerId, action, scope, delegatable, ttlSeconds, priorChain, workNonce, workChallenge }) {
      await this._assertTransitiveSubject(subjectPeerId, priorChain, action, scope)

      const config = readIssueLimitConfig()
      if (config) {
        const now = Date.now()
        this._issueTimes = this._issueTimes.filter(t => now - t < config.windowMs)
        if (this._issueTimes.length >= config.limit) {
          throw new Error('issuance limit exceeded')
        }
      }

      if (this._stakePolicy) {
        // Missing, slashed, expired, insufficient, or stale: this node may not sign.
        if (this._stakePolicy.checkIssuer(this.peerId)) throw new Error('stake lock not active')
      }

      const workBits = readIssueWorkBits()
      if (workBits != null) {
        if (workNonce == null || workChallenge == null
          || workNonce === '' || workChallenge === '') {
          throw new Error('issuance work missing')
        }
        if (!this._acceptWorkChallenge(workChallenge)) {
          throw new Error('issuance work invalid')
        }
        if (!hashMeetsWork({
          issuerPeerId: this.peerId,
          subjectPeerId,
          action,
          challenge: workChallenge,
          nonce: workNonce,
          bits: workBits
        })) {
          throw new Error('issuance work invalid')
        }
        this._consumeWorkChallenge(workChallenge)
      }

      const token = await issueCapability({
        issuerPeerId: this.peerId,
        issuerKey:    this.privateKey,
        subjectPeerId,
        action,
        scope,
        delegatable,
        ttlSeconds,
        workNonce: workBits != null ? workNonce : null,
        workChallenge: workBits != null ? workChallenge : null
      })
      if (config) this._issueTimes.push(Date.now())
      this._issuedTokenIds.add(token.tokenId)
      console.log(`[TrustManager:${this._shortId()}] Issued token ${token.tokenId.slice(0, 8)}… → ${subjectPeerId.slice(0, 12)}… (${action})`)
      return [token] // returns as a chain (root-only)
    }

    // ── Delegation ─────────────────────────────────────────────────────────

    /**
     * Extend a received chain by delegating to a new subject.
     * This node must be the current chain's last subject.
     *
     * @param {object[]} parentChain
     * @param {string}   newSubjectPeerId
     * @param {boolean}  [delegatable=false]
     * @param {number}   [ttlSeconds=1800]
     * @returns {object[]} — extended chain
     */
    async delegate ({ parentChain, newSubjectPeerId, delegatable = false, ttlSeconds = 1800, rotation = null }) {
      const parentToken = parentChain[parentChain.length - 1]
      let successor = false
      if (rotation) {
        const linked = rotation.previousPeerId === parentToken.subject
          && rotation.nextPeerId === this.peerId
          && await verifyPeerRotation(rotation)
        if (!linked) throw new Error('invalid peer rotation')
        successor = true
      }

      const newToken = await delegateCapability({
        parentToken,
        delegatorPeerId:  this.peerId,
        delegatorKey:     this.privateKey,
        newSubjectPeerId,
        delegatable,
        ttlSeconds,
        successor
      })

      this._issuedTokenIds.add(newToken.tokenId)
      const extended = extendChain(parentChain, newToken)
      console.log(`[TrustManager:${this._shortId()}] Delegated → ${newSubjectPeerId.slice(0, 12)}… | chain: ${summariseChain(extended)}`)
      return extended
    }

    // ── Verification ───────────────────────────────────────────────────────

    /**
     * Verify a delegation chain presented by a peer.
     * @param {object[]} chain
     * @param {string}   claimedSubject — PeerID of the presenting peer
     * @returns {{ valid: boolean, reason: string, depth: number }}
     */
    async verify ({ chain, claimedSubject, rotations = [] }) {
      const result = await verifyChain(
        chain,
        claimedSubject,
        (peerId) => this._resolvePublicKey(peerId),
        this.registry.asSet(chain),
        this._trustedRootIssuers,
        rotations,
        readIssueWorkBits()
      )
      if (result.valid && this._stakePolicy) {
        // Allowlisted roots are an existing verifier-local decision; stake is a
        // second, separate gate and does not apply to them.
        const rootIssuer = chain[0].issuer
        const allowlisted = this._trustedRootIssuers?.has(rootIssuer) === true
        if (!allowlisted) {
          const blocked = this._stakePolicy.checkRoot(rootIssuer)
          if (blocked) {
            result.valid = false
            result.reason = blocked
          }
        }
      }
      console.log(`[TrustManager:${this._shortId()}] Verify chain from ${claimedSubject.slice(0, 12)}…: ${result.valid ? '✅ VALID' : '❌ INVALID'} — ${result.reason}`)
      return result
    }

    /**
     * Count a distinct verified token for this subject. The same token counts once.
     * An invalid chain throws before the score changes. This score is local and
     * is not published on /agentrust/1.0.0/trust-gossip.
     * @param {object} opts
     * @param {string} opts.subjectPeerId
     * @param {object[]} opts.chain
     * @returns {Promise<number>}
     */
    async observe ({ subjectPeerId, chain }) {
      const result = await this.verify({ chain, claimedSubject: subjectPeerId })
      if (!result.valid) throw new Error('unproven capability')
      const tokenId = chain[chain.length - 1]?.tokenId
      if (typeof tokenId !== 'string') throw new Error('unproven capability')
      let seen = this._capabilityScores.get(subjectPeerId)
      if (!seen) {
        seen = new Set()
        this._capabilityScores.set(subjectPeerId, seen)
      }
      seen.add(tokenId)
      return seen.size
    }

    /**
     * Local count of distinct verified token ids for a Peer ID.
     * @param {string} peerId
     * @returns {number}
     */
    capabilityScore (peerId) {
      return this._capabilityScores.get(peerId)?.size ?? 0
    }

    // ── Revocation ─────────────────────────────────────────────────────────

    /**
     * Revoke a token this node issued. Broadcasts via GossipSub.
     * @param {string} tokenId
     * @param {string} [reason]
     */
    async revoke ({ tokenId, reason = '' }) {
      if (!this._issuedTokenIds.has(tokenId)) {
        throw new Error('only the token issuer may revoke it')
      }
      const event = await createRevocationEvent({
        tokenId,
        revokerPeerId: this.peerId,
        revokerKey:    this.privateKey,
        reason
      })
      this.registry.record(event) // record locally first
      await broadcastRevocation(this.libp2p, event)
      console.log(`[TrustManager:${this._shortId()}] Revoked token ${tokenId.slice(0, 8)}… | reason: "${reason}"`)
    }

    // ── Helpers ────────────────────────────────────────────────────────────

    /**
     * Returns registry stats (for experiment logging).
     */
    stats () {
      return {
        peerId:          this.peerId,
        revokedCount:    this.registry.size(),
        knownPeers:      this._publicKeys.size
      }
    }

    _shortId () {
      return this.peerId.slice(0, 10) + '…'
    }
  }
