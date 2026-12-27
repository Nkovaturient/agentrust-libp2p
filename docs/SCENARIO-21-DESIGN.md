# Scenario 21 and 22 design — slashing evidence, and one Base Sepolia sample

Status: **scenario 21 is [MEASURED] locally** — `packages/trust/src/stakeEvidence.js`, `packages/trust/test/stake-evidence.test.js` (4 cases), `packages/experiments/scenario-21-slash-evidence.js`, canonical row `21-slash-evidence`, paper §6.21, gate at 21 rows. The contract now requires `evidenceHash` on `slash`, records a pending slash, and exposes `challenge` / `settle`; scenario 20 re-ran against that contract and passes. **Scenario 22 is built and fork-verified**: `scripts/run-stake-public.mjs` (`npm run experiment:stake:public`), env-only key handling; the public row needs a funded `STAKE_DEPLOYER_PK`. **Scenario 23 (arbiter threshold) is built and measured on anvil**: 2-of-3 approvals, dispute window, challenge cancels.

Two separate gaps here, deliberately kept apart:

- **Scenario 21 — slashing evidence (local, offline, in the canonical suite).** Today `slash(bytes32,uint256)` is whatever the arbiter says. This designs the smallest evidence envelope a verifier can actually recompute, and measures that a slash without matching evidence is refused.
- **Scenario 22 — one Base Sepolia sample (separate script, one row).** The same gate and the same contract on a public testnet, reported the way scenario 16 and 20 are: one sample, not a cost curve.

## Compiler and chain facts (checked, not assumed)

- `solc` releases now include **0.8.39** and **0.9.0**. `StakeLock.sol` compiles unchanged under both.
- The repo pins **`solc = "0.8.39"`** with `pragma solidity >=0.8.24 <0.10.0`, so a 0.9.0 build is possible later without touching the source.
- `evm_version = "cancun"`, which Base Sepolia (OP Stack, chainId **84532**) supports. `https://sepolia.base.org` answered `eth_chainId` `0x14a34` at the time of writing.
- The bond is L2 ETH, not a token: one less approval path, and the slash is a plain value transfer.

## Scenario 21 — slashing evidence

Implemented and measured; see paper §6.21. The dispute window is a contract constant and is not exercised by the local scenario.

### Question

Can a slash carry evidence that a verifier recomputes offline, and is a slash without such evidence refused?

### What can actually be proven here

Capability tokens are unique, so "equivocation" is not well defined the way it is for consensus votes. What *is* checkable offline:

> Two root tokens, both signed by the same issuer Peer ID, both valid, both unrevoked, for the same `subject` and `action`, with different `tokenId`s.

That is double issuance by one key, and any verifier can check it with the keys it already has. It is the only evidence kind this prototype can prove without new trust.

### Evidence envelope

```js
// packages/trust/src/stakeEvidence.js
{
  kind: 'double-issue',        // only kind measured in scenario 21
  issuerPeerId: string,
  subjectPeerId: string,
  action: string,
  tokenIds: [string, string],
  evidenceHash: sha256(canonicalJson(payload))
}
```

`canonicalJson` is a fixed form (sorted keys, no whitespace, numbers as strings) so two nodes hash the same bytes. `verifySlashEvidence(evidence, { getPublicKey, revocationSet })` re-checks both tokens and the hash. It returns `{ ok, reason }` with reasons `evidence hash mismatch`, `tokens are identical`, `subjects differ`, `signature invalid`, `token revoked`.

Contract change (small):

```solidity
function slash(bytes32 peerIdHash, uint256 amount, bytes32 evidenceHash) external; // evidenceHash != 0
function slashOf(bytes32 peerIdHash) external view returns (uint256 slashedUnits, bytes32 evidenceHash, address by, uint64 at);
```

The contract still cannot judge evidence; it only binds a slash to a hash. That stays in the honest-limits section, not hidden.

### Dispute window (the part that makes the arbiter less absolute)

A slash does not move funds immediately:

1. `slash(...)` records `pendingSlash { amount, evidenceHash, unlockAt = block.timestamp + disputeWindow }` and freezes the bond.
2. `challenge(bytes32 peerIdHash, bytes32 evidenceHash)` callable by anyone while pending: cancels the pending slash and clears the freeze.
3. After `unlockAt` with no challenge, anyone may `settle(bytes32 peerIdHash)`, which pays the arbiter.

PoC honesty: a challenge cancels, there is no adjudication and no second arbiter. The window is a delay, not a court. `disputeWindow` is constructor-set (e.g. 1 day on testnet, 7 days in prose).

### Scenario 21 steps (local, no chain)

`packages/experiments/scenario-21-slash-evidence.js`, local mode only:

1. Verifier accepts two root tokens from one issuer for the same subject and action (both valid, both unrevoked) — the evidence exists.
2. Build evidence, recompute `evidenceHash` with a second process-independent helper: expect equal.
3. `verifySlashEvidence` returns ok for the pair.
4. Tampered evidence (one tokenId changed) → `evidence hash mismatch`; identical tokens → `tokens are identical`; a revoked token → `token revoked`.
5. Stake policy: bond slashed with valid evidence → tokens rejected `root stake slashed` (reuses scenario 19 logic).
6. Bond slashed with `evidenceHash = 0` → policy refuses the snapshot as `root stake evidence missing` (new reason, verifier-side, so the gate is not silently satisfied by a bare slash).

`metrics`: `doubleIssueAccepted`, `hashRecomputedEqual`, `evidenceAccepted`, `tamperedRejected`, `identicalRejected`, `revokedRejected`, `slashedAfterEvidence`, `zeroHashRejected`, `evidenceKind`, `disputeWindowSeconds`.

`passed` needs all true. The reason string must say the evidence is a double-issue pair and that the contract does not adjudicate it.

### Files for 21

| File | Change |
|---|---|
| `packages/trust/src/stakeEvidence.js` | new: canonical form, hash, `verifySlashEvidence` |
| `packages/trust/src/stake.js` | snapshot entries gain `evidenceHash`; new reason `root stake evidence missing` |
| `contracts/src/StakeLock.sol` | `evidenceHash` on slash, `pendingSlash`, `challenge`, `settle`, `slashOf` |
| `packages/trust/test/stake-evidence.test.js` | canonical hash, four reject reasons, zero-hash policy |
| `packages/experiments/scenario-21-slash-evidence.js` | the eight steps above |
| `packages/experiments/runner.js`, canonical, `scripts/verify-submission.mjs` | register 21, append row, gate to 21 |

## Scenario 22 — one Base Sepolia sample

Built as `npm run experiment:stake:public`; ran green against a Base Sepolia fork (chainId 84532). The public-network row appears only with a funded key.

`npm run experiment:stake:public`, not part of `npm run experiment`, mirroring 16 and 20.

1. Read `BASE_SEPOLIA_RPC` (default `https://sepolia.base.org`) and `STAKE_DEPLOYER_PK` from the environment. Never from the repo, never printed. Missing either → exit with a clear message and no row.
2. Deploy `StakeLock` with `solc 0.8.39` and `evm_version cancun`; record address and deploy tx hash.
3. Lock 0.001 ETH for a fresh Ed25519 Peer ID; wait **2 confirmations**.
4. Pin a snapshot with `chainId: 84532`, `blockNumber`, `blockHash`. Verify a freshly issued root → accepted.
5. `slash` with the scenario 21 evidence hash; wait 2 confirmations; re-pin; verify → `root stake slashed`.
6. Record `gasUsedLock`, `gasUsedSlash`, `effectiveGasPrice`, and `latencyMs` (submit → receipt) per transaction.

Row fields: `public: true`, `chain: 'base-sepolia'`, `chainId`, `contract`, `blockNumber`, `blockHash`, `confirmations`, `bondWei`, `evidenceHash`, `gasUsed*`, `latencyMs`, `unstakedRejected`, `stakedAccepted`, `slashedRejected`, `measuredAt`.

**What 22 is not.** Two confirmations on an L2 with a centralised sequencer is a trust assumption, not finality. One sample is not a cost curve, not liveness, and not a security parameter. Gas numbers describe one testnet moment.

## Falsifiers

- **Reorg after pinning.** If the pinned `blockHash` is not the hash at that height later, the snapshot is void. The script must compare and fail loudly rather than report a pass.
- **Evidence canonicalisation drift.** Two nodes hashing different bytes breaks the whole envelope. Fix: one canonical encoder, used by producer and verifier, with a Jest round-trip.
- **Zero-hash slash silently accepted.** Scenario 21 step 6 exists exactly to prove it is not.
- **Arbiter slashes garbage.** Allowed by the contract on purpose; recorded as a limit, not papered over. The dispute window delays it; it does not adjudicate.

## Honest limits to write into §6.21 / §6.22 and the threat model

- Evidence proves one narrow fact (double issuance by one key). Breach of an off-chain agreement is not provable here.
- The arbiter remains a single address. A challenge cancels; nothing decides.
- Public-chain sample: one bond, one path, two confirmations, testnet ETH.
- Stake still prices one identity; it does not bound the cost of many funded Peer IDs.

## Non-goals

- M-of-N arbiters, escalation, or a governance token.
- Zero-knowledge slashing proofs, or proving misbehaviour that is not a signed conflict.
- Mainnet deployment, audits, upgrade proxies.
- Measuring gas across configurations; one sample only.

## Order of work

1. `stakeEvidence.js` + Jest (offline, fast, no chain).
2. Contract: `evidenceHash`, pending slash, challenge, settle; `forge test` if a test file is added, otherwise keep `forge build` plus the anvil sample.
3. Scenario 21 in the local suite; canonical row; gate to 21.
4. Scenario 22 script; run once on Base Sepolia; append the row by hand-run, gate to 22.
