# Scenario 19 design — stake-gated issuance

Status: **scenario 19 is [MEASURED] locally** — `packages/trust/src/stake.js`, `TrustManager.setStakeRequirement`, `packages/trust/test/stake.test.js` (4 cases), `packages/experiments/scenario-19-stake-gate.js`, canonical row `19-stake-gate` in `results/experiment-run-canonical.json`, paper §6.19, and the gate at 19 rows. **Scenario 20 is [MEASURED] as one sample**: `contracts/src/StakeLock.sol`, `packages/experiments/lib/evmStake.js`, `scripts/run-stake-sample.mjs` (`npm run experiment:stake`), canonical row `20-stake-sample`, paper §6.20. Private anvil chain, one arbiter address, no dispute process, no public network.

This is the last roadmap item that is not CPU cost. Scenario 06 is an in-process rate limit, 08 is transitive issuance, 15 and 18 are hashing work. None of them stops an attacker who can afford fresh Peer IDs; a slashable lock is the first mechanism here whose cost is economic rather than per-hash.

## Question

If a verifier accepts a root issuer only when that root holds a slashable lock, does the verifier refuse an unstaked root, and what happens to tokens issued by that root once the lock is slashed or expires?

Second, narrower: can the verifier keep that decision offline, without a chain dial inside `verify`?

## Rail decision

**EVM (Base Sepolia for the live sample, `anvil` for CI).** Reasons:

- A bond is a plain lock contract: `lock`, `topUp`, `withdraw after lockUntil`, `slash`. No actor system, no validator delegation, no Cairo.
- `anvil` is deterministic and local, so the canonical scenario stays one command with no faucet, no RPC key, no pending-receipt flakiness.
- viem is a small dependency and the workspace already treats EVM funding as its normal rail.

Rejected, with reasons worth keeping:

- **Filecoin.** It is the most libp2p-native chain, and that is the whole argument for it. But collateral there is storage pledge locked inside miner actors. A generic "lock X as a bond for a Peer ID" needs actor plumbing and a lotus devnet — high cost, and it would make the canonical scenario non-local. Filecoin stays prose in the paper, no dependency.
- **NEAR.** Native staking is validator delegation with epochs and seat prices, not a slashable bond. near-api-js plus testnet RPC would also put a network call on the happy path.
- **Starknet.** Matches the session-policy work in the sibling app, but brings Cairo and a Sepolia RPC into a JavaScript research repo, and that workspace already hit 403s and pending-receipt timeouts there.

**The protocol does not learn any chain.** One adapter:

```js
// packages/trust/src/stake.js
createStakeSource({ kind: 'local' | 'evm' | 'none' })
  // .lock({ peerId, units, lockUntilMs })
  // .slash({ peerId })
  // .snapshot() -> { sourceRef, locks: Map<peerId, { units, lockUntilMs, slashed }> }
```

`local` is in-memory and is what scenario 19 measures. `evm` reads a lock contract and returns the same shape with `sourceRef` set to the block number and hash. `none` is the default and changes nothing (scenarios 01–18 keep their behaviour). 

## What the verifier needs

Offline-first still holds: `verify` must not dial a chain. It reads a **pinned snapshot**:

- `setStakeRequirement({ minUnits, snapshot })` on the verifier. Opt-in, default off.
- Applies **only to roots** that are not listed by `setTrustedRootIssuers`. An allowlisted root is already a policy decision; demanding stake as well is a second gate the scenario should not conflate.
- Snapshot carries `sourceRef` (block number/hash, or `local`) and a `maxAgeMs`. A snapshot older than `maxAgeMs` is refused with `root stake stale` rather than silently trusted.

New failure reasons, all before any chain interpretation is attempted:

| Reason | When |
|---|---|
| `root stake missing` | policy on, root has no lock entry |
| `root stake insufficient` | locked units below `minUnits` |
| `root stake expired` | `lockUntilMs` in the past at snapshot time |
| `root stake slashed` | lock flagged slashed |
| `root stake stale` | snapshot older than `maxAgeMs` |

`issue()` on a staked issuer also refuses to sign when its own lock is slashed or expired (`stake lock not active`). That is the issuer-side half of the same rule; it prevents new tokens but cannot retroactively stop a root that still holds its key.

## Contract shape (smallest that is honest)

```solidity
// one bond account per Peer ID hash; arbiter is a single address in the PoC
function lock(bytes32 peerIdHash, uint256 units, uint64 lockUntil) external;
function topUp(bytes32 peerIdHash, uint256 units) external;
function withdraw(bytes32 peerIdHash) external;           // only after lockUntil
function slash(bytes32 peerIdHash, uint256 units) external; // only arbiter
function lockOf(bytes32 peerIdHash) external view returns (uint256 units, uint64 lockUntil, bool slashed);
```

`peerIdHash = sha256(peerIdString)` so the chain never stores a libp2p Peer ID and the verifier recomputes it from the token. PoC honesty: the arbiter is one address, chosen by the deployer. There is no dispute process, no slashing evidence format, and no decentralised arbiter. The contract measures that a bond can be locked and removed, not that justice is decentralised.

## Scenario 19 — local registry, canonical

Implemented. Status and limits are in paper §6.19.

`packages/experiments/scenario-19-stake-gate.js`, registered in `runner.js` for local mode only. Docker stays 01–05.

1. **Policy off baseline.** Root with no lock: issue and verify a depth-1 token. Expect accept (nothing changed for 01–18).
2. **Unstaked root.** Policy on with `minUnits` set, snapshot empty. Expect reject with exactly `root stake missing`.
3. **Staked root.** Lock exactly `minUnits` for that root, refresh snapshot. Expect accept; issue and verify a depth-2 chain.
4. **Expired lock.** Move `lockUntilMs` into the past in the snapshot. Expect reject with `root stake expired`.
5. **Slashed root, existing token.** Restore a live lock, issue, verify once, then slash and refresh. Expect that same token to be rejected with `root stake slashed` — i.e. the gate is re-evaluated at verify, not only at mint.
6. **Slashed root, new mint.** `issue()` on that issuer throws `stake lock not active`.
7. **Descendant chain.** A token delegated before the slash, presented after, must also be rejected: a chain inherits its root's stake status.
8. **Unrelated staked root.** A second, properly staked root still issues and verifies, so the scenario is not passing by rejecting everything.

`metrics`: `policyOffAccepted`, `unstakedRejected`, `stakedAccepted`, `expiredRejected`, `slashedExistingRejected`, `slashedNewMintRejected`, `slashedDescendantRejected`, `otherStakedRootAccepted`, `minUnits`, `rejectReasons`, `snapshotSourceRef`.

`passed` is true only when all eight booleans hold and every reject reason string matches the table exactly. The scenario `reason` must state that the lock is an in-process registry, not a chain, and that no arbiter or slashing evidence was exercised.

## Scenario 20 — one on-chain sample (separate, like 16)

Built and measured once: `anvil` on chainId 31337, `StakeLock` at block 3, `bondWei` 1e15, missing → accepted → slashed. Still not a public-network, cost, liveness, or finality claim.

`scripts/run-stake-sample.mjs`, not in `npm run experiment`. It deploys or connects to the lock contract on `anvil` (CI) or Base Sepolia (live), locks units for a fresh Peer ID, then runs the same verifier policy against an `evm` snapshot. It appends one row with `sourceRef` (block number + hash), `units`, and the four reject/accept outcomes. One sample is a plumbing check, not a cost or liveness claim.

## What would falsify this design

- **Verifier accepts after slash** because the snapshot TTL is longer than the reader thinks. Mitigation: `maxAgeMs` is explicit, `root stake stale` is measured, and metrics record `sourceRef` so the reader knows which block the decision used.
- **Time-of-check/time-of-use.** A token can verify before the slash lands and be rejected after: the real window is snapshot staleness, not chain finality. Must be said in §6.19, not papered over.
- **The gate is trivially bypassed** by an allowlisted root. True by design — allowlist and stake are separate policies. If a deployment lists a root, stake is not enforced for it.

## Honest limits (write these into §6.19 and `docs/threat-model.md`)

- The measured row is a **local registry**, not a chain. It proves the policy logic and the token-level consequence, not economic security.
- No arbiter, no slashing evidence, no dispute path, no stake-size calibration. The PoC cannot say what `minUnits` should be.
- Stake makes issuance expensive **for one identity**. It does not stop a funded attacker from locking bonds with many Peer IDs; that is a Sybil-cost question this scenario does not answer.
- One on-chain sample (scenario 20) is plumbing, not liveness, cost, or finality.

## Files

| File | Change |
|---|---|
| `packages/trust/src/stake.js` | new: `createStakeSource`, `createStakePolicy`, reason strings |
| `packages/trust/src/TrustManager.js` | `setStakeRequirement`, verify hook on roots, `issue` self-check |
| `packages/trust/test/stake.test.js` | unit: five reasons, policy off, allowlisted root unaffected, descendant inheritance |
| `packages/experiments/lib/stakeRegistry.js` | local snapshot helper used by the scenario |
| `packages/experiments/scenario-19-stake-gate.js` | the eight steps above |
| `packages/experiments/runner.js` | register 19, local mode only |
| `scripts/run-stake-sample.mjs` | optional scenario 20 (anvil / Base Sepolia) |
| `results/experiment-run-canonical.json` | append `19-stake-gate`; do not rewrite 01–18 |
| `scripts/verify-submission.mjs` | gate to 19 |
| `docs/STATUS.md`, `docs/REPRODUCTION.md`, `docs/threat-model.md`, `docs/protocol-spec.md`, `paper/Agentrust-Libp2p.md` §6.19 + §7.1, `README.md`, `AGENTS.md` | document the measured row and the limits |

## Non-goals for this scenario

- Decentralised arbiter, dispute process, equivocation-proof slashing.
- Token design, auctions, stake delegation, yield.
- Cross-chain or light-client proof of the lock. The verifier trusts a snapshot, and says so.
- Calibrating `minUnits` against real attacker cost.
- Docker rows for 19. Local is enough for the first measured version.
