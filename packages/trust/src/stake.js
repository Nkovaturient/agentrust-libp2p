/**
 * stake.js
 * AgentTrust — opt-in stake-gated root issuance.
 *
 * A root issuer is accepted only when a verifier holds a pinned snapshot of a
 * slashable lock for that Peer ID. The check is verifier-local and offline: it
 * never dials a chain inside verify(). `local` is an in-process registry used by
 * scenario 19. An `evm` source would fill the same snapshot shape from a lock
 * contract. Default is off, so scenarios 01–18 keep their behaviour.
 *
 * See docs/SCENARIO-19-DESIGN.md.
 */

export const STAKE_REASONS = {
  missing: 'root stake missing',
  insufficient: 'root stake insufficient',
  expired: 'root stake expired',
  slashed: 'root stake slashed',
  stale: 'root stake stale',
  evidenceMissing: 'root stake evidence missing',
  issueBlocked: 'stake lock not active'
}

const DEFAULT_MAX_AGE_MS = 60_000

function normaliseLock (entry) {
  if (!entry || typeof entry !== 'object') return null
  const units = Number(entry.units)
  if (!Number.isFinite(units)) return null
  const lockUntilMs = Number(entry.lockUntilMs)
  return {
    units,
    lockUntilMs: Number.isFinite(lockUntilMs) ? lockUntilMs : 0,
    slashed: entry.slashed === true,
    evidenceHash: typeof entry.evidenceHash === 'string' ? entry.evidenceHash : null
  }
}

/**
 * A lock source. `local` keeps locks in process memory; `none` is the default
 * and reports an empty snapshot.
 *
 * @param {object} [opts]
 * @param {'local'|'none'} [opts.kind]
 */
export function createStakeSource ({ kind = 'local' } = {}) {
  if (kind !== 'local' && kind !== 'none') {
    throw new Error(`unknown stake source '${kind}'`)
  }
  const locks = new Map()

  return {
    kind,

    /** @returns {{ units: number, lockUntilMs: number, slashed: boolean }} */
    lock ({ peerId, units, lockUntilMs }) {
      const entry = normaliseLock({ units, lockUntilMs, slashed: false })
      if (!entry) throw new Error('stake lock needs numeric units')
      if (typeof peerId !== 'string' || peerId.length === 0) throw new Error('stake lock needs a peer id')
      locks.set(peerId, entry)
      return { ...entry }
    },

    slash ({ peerId, evidenceHash = null }) {
      const entry = locks.get(peerId)
      if (!entry) throw new Error(STAKE_REASONS.missing)
      entry.slashed = true
      entry.evidenceHash = typeof evidenceHash === 'string' ? evidenceHash : null
      return { ...entry }
    },

    withdraw ({ peerId }) {
      const entry = locks.get(peerId)
      if (!entry) return false
      locks.delete(peerId)
      return true
    },

    lockOf (peerId) {
      const entry = locks.get(peerId)
      return entry ? { ...entry } : null
    },

    /**
     * Freeze the current locks into a pinned snapshot. A verifier reads this, not
     * the live registry, so one verify() call sees one consistent state.
     */
    snapshot ({ now = Date.now(), sourceRef = 'local' } = {}) {
      const copy = new Map()
      for (const [peerId, entry] of locks) copy.set(peerId, { ...entry })
      return { sourceRef, capturedAtMs: now, locks: copy }
    }
  }
}

/**
 * Verifier-local stake policy. Apply it with TrustManager.setStakeRequirement().
 * Applies only to roots the verifier did not allowlist, and never dials a chain.
 *
 * @param {object} opts
 * @param {number} opts.minUnits
 * @param {object} opts.snapshot  — output of source.snapshot()
 * @param {number} [opts.maxAgeMs]
 * @param {boolean} [opts.requireEvidence] — a slash without an evidence hash is refused
 * @param {() => number} [opts.now]
 */
export function createStakePolicy ({ minUnits, snapshot, maxAgeMs = DEFAULT_MAX_AGE_MS, requireEvidence = false, now = Date.now } = {}) {
  const min = Number(minUnits)
  if (!Number.isFinite(min) || min < 0) throw new Error('stake policy needs numeric minUnits')
  const maxAge = Number.isFinite(maxAgeMs) ? Number(maxAgeMs) : DEFAULT_MAX_AGE_MS
  let pinned = snapshot ?? { sourceRef: 'local', capturedAtMs: now(), locks: new Map() }

  function lockFor (peerId) {
    const entry = pinned.locks?.get?.(peerId)
    return normaliseLock(entry)
  }

  function check (peerId) {
    const age = now() - Number(pinned.capturedAtMs)
    if (!Number.isFinite(age) || age > maxAge) return STAKE_REASONS.stale

    const entry = lockFor(peerId)
    if (!entry) return STAKE_REASONS.missing
    if (entry.slashed) {
      // A bare slash with no evidence hash is not a decision a verifier can check.
      if (requireEvidence && !entry.evidenceHash) return STAKE_REASONS.evidenceMissing
      return STAKE_REASONS.slashed
    }
    if (entry.lockUntilMs <= now()) return STAKE_REASONS.expired
    if (entry.units < min) return STAKE_REASONS.insufficient
    return null
  }

  return {
    minUnits: min,
    maxAgeMs: maxAge,

    /** Pin a fresh snapshot. Returns the snapshot for metrics. */
    setSnapshot (next) {
      if (!next || !(next.locks instanceof Map)) throw new Error('snapshot needs a locks Map')
      pinned = next
      return pinned
    },

    snapshot () {
      return pinned
    },

    sourceRef () {
      return pinned.sourceRef
    },

    /** @returns {string|null} reject reason for a root issuer */
    checkRoot (peerId) {
      return check(peerId)
    },

    /** @returns {string|null} reject reason for this node as an issuer */
    checkIssuer (peerId) {
      return check(peerId)
    }
  }
}
