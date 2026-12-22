/**
 * stakeRegistry.js
 * Local stake source for scenario 19. In-process only: it stands in for a lock
 * contract so the scenario stays deterministic and offline. A verifier reads a
 * pinned snapshot, never this live map.
 */

import { createStakeSource, createStakePolicy } from '@agentrust/trust/stake'

export function createLocalStakeRegistry ({ minUnits = 100, maxAgeMs = 60_000 } = {}) {
  const source = createStakeSource({ kind: 'local' })

  return {
    source,
    minUnits,

    policy () {
      return createStakePolicy({ minUnits, maxAgeMs, snapshot: source.snapshot() })
    },

    /** Pin the current locks into an existing policy. */
    refresh (policy) {
      return policy.setSnapshot(source.snapshot())
    }
  }
}
