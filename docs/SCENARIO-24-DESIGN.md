# Scenario 24 and 25 design — challenge adjudication, 1-of-1 and 2-of-3

Status: **both scenarios are [MEASURED] on anvil** — contract state machine with proposer and challenge bonds, `adjudicate`, `verdictOf`; rows `24-challenge-adjudication` and `25-multisig-adjudication` in the canonical file; paper §6.24–§6.25; gate requires the full 30-row canonical pass. Scenario 23's third check was re-specified: a challenge now stops settlement (`challenge pending`) instead of cancelling outright.

Two gaps this closes, and one it deliberately leaves open:

- **Scenario 24 — adjudication with a single arbiter (1-of-1).** Today `challenge` cancels a pending slash and that is the whole remedy. Anyone can block any slash for free, forever, and the arbiter can simply re-propose. This scenario adds a bonded challenge and a **review round with a decision**, so a challenge has a verdict instead of a veto.
- **Scenario 25 — the same adjudication with 2-of-3 arbiters on both sides.** Proposer set and review set are disjoint; each needs two of three. Same contract, different constructor arguments.
- **Not closed:** the arbiter and the reviewer are still constructor choices. No on-chain reading of the evidence bytes. No slashing of the arbiter's own bond for a bad proposal.

## The actual decision being made

For `double-issue` evidence the verdict is **deterministic**: any node re-runs `verifySlashEvidence` and gets the same answer (scenario 21). So a reviewer is not judging intent; it is attesting "I recomputed this hash and both tokens check out".

That matters for the trust story: a review round is an **attestation set over a checkable claim**, not a vote about truth. It also means adjudication stays off-chain (Solidity cannot cheaply re-check two Ed25519 signatures), and the chain only records who attested and when.

For future, non-deterministic evidence kinds (an off-chain breach), adjudication would be a genuine vote. This design does not pretend to solve that; it says so in §Limits.

## State machine

```
        slash() by proposer (bond required)
  IDLE ─────────────────────────────► PENDING ── settle (t≥window) ──► SETTLED
    ▲                                    │
    │                                    │ challenge() (challenge bond)
    │                                    ▼
    └──────── cancel (verdict: reject) ── CHALLENGED ── review() (t≥window) ──► REVIEWING
                                             │                                     │
                                             └── verdict: reject ◄─────────────────┘
```

Rules that matter:

1. **No new evidence while a slash is live.** A second `slash` with a different `evidenceHash` is rejected while `PENDING`, `CHALLENGED`, or `REVIEWING`. It was allowed before (it reset approvals); that reset is exactly the bypass this removes. A new proposal is possible only after `SETTLED` or after a cancel.
2. **Slash bond.** The proposer locks `slashBond` on the first approval. A verdict of `reject` (review rejects, or review window lapses) forfeits it to the treasury. This prices garbage slashes.
3. **Challenge bond.** The challenger locks `challengeBond`. A verdict of `approve` forfeits it to the treasury. This prices free vetoes.
4. **Fail-open toward the bond holder.** If the review round does not reach quorum inside `reviewWindow`, the slash is cancelled and both bonds return. Slashing without a decision is worse than not slashing.
5. **One vote per reviewer.** `reviewVote` records `(peerIdHash, reviewer)` and is refused twice.
6. **Reviewer set must be disjoint from the proposer set** in scenario 25. Enforced in the constructor for the measured configuration; a shared key makes the round theatre.

## Contract surface (additions to `StakeLock.sol`)

```solidity
struct Bond {
    uint256 units; uint64 lockUntil; bool slashed;
    uint256 pendingAmount; bytes32 pendingEvidence; uint64 pendingUnlock; bool pendingActive;
    uint256 approvals;
    uint256 slashBond;            // proposer's bond, forfeited on a rejected verdict
    uint256 challengeBond;        // challenger's bond, forfeited on an approved verdict
    uint64 reviewUnlock;          // end of the review round
    uint256 reviewApprovals;
    uint8 state;                  // 0 IDLE, 1 PENDING, 2 CHALLENGED, 3 REVIEWING, 4 SETTLED
}

function slash(bytes32 h, uint256 amount, bytes32 evidenceHash) external payable;
function challenge(bytes32 h, bytes32 evidenceHash) external payable;
function review(bytes32 h, bytes32 evidenceHash, bool approve) external;   // review set only
function settle(bytes32 h) external;      // PENDING: t≥window ; CHALLENGED: t≥reviewWindow lapses
function adjudicate(bytes32 h) external;  // REVIEWING: quorum reached, moves funds by verdict
function verdictOf(bytes32 h) external view returns (uint8 state, uint256 approvals, uint256 reviewApprovals);
```

Constructor grows to:

```solidity
constructor(
  address[] proposers, uint256 proposerThreshold,
  address[] reviewers, uint256 reviewerThreshold,
  uint64 disputeWindow, uint64 reviewWindow,
  uint256 slashBond, uint256 challengeBond
)
```

A 1-of-1 deployment is `proposers=[A], 1, reviewers=[B], 1`; the 2-of-3 deployment is `proposers=[A,B,C], 2, reviewers=[D,E,F], 2`.

## Scenario 24 — 1-of-1 (anvil)

`npm run experiment:stake` gains a third block, row `24-challenge-adjudication`.

| # | Action | Expected |
|---|---|---|
| 1 | proposer slashes with evidence, challenger challenges with a bond | state `CHALLENGED`, both bonds held |
| 2 | reviewer `review(approve=false)` after quorum | state `CANCELLED`; challenger bond returned; proposer's `slashBond` forfeited to treasury; bond is live again |
| 3 | re-propose the same evidence, challenge again | allowed — the earlier cancel did not blacklist the evidence |
| 4 | reviewer `review(approve=true)` | `adjudicate` settles; challenger's bond forfeited; bond slashed |
| 5 | proposer tries a second `slash` with different evidence while `CHALLENGED` | revert `slash in progress` |
| 6 | review window lapses with no vote | cancel, both bonds returned (`fail open`) |

Metrics: `challengedState`, `rejectVerdictCancels`, `slashBondForfeited`, `reProposalAllowed`, `approveVerdictSettles`, `challengeBondForfeited`, `secondEvidenceRefused`, `lapsedReviewCancels`, `slashBond`, `challengeBond`, `reviewWindowSeconds`.

## Scenario 25 — 2-of-3 on both sides (anvil)

Row `25-multisig-adjudication`, same six checks with thresholds:

- one proposer approval is not enough to reach `PENDING` quorum → first propose, then `settle` reverts `threshold not met`;
- two of three proposers open the slash;
- one reviewer vote is not enough to decide → `adjudicate` reverts `review threshold not met`;
- two reviewer votes decide;
- a reviewer outside the set is refused (`not reviewer`);
- a proposer key is refused in `review` (`not reviewer`), proving the sets are disjoint.

## Falsifiers

- **Free veto survives** if `challengeBond` can be zero. The constructor must reject `challengeBond == 0`.
- **Evidence swap bypass** if a new `slash` resets a live round. Rule 1 exists precisely to test it (step 5).
- **Review window lapses on purpose** by a colluding reviewer set to force cancels. Fail-open means the attacker loses nothing on a cancel except the proposer bond. Recorded as a limit; the eventual fix is reviewer staking, not a bigger window.
- **Same key on both sides** makes the verdict theatre. The constructor allows it (a 1-of-1 needs two addresses, which may be the same operator); scenario 24 must therefore state `reviewerIsDistinctKey: true/false` honestly, and scenario 25 must assert disjointness.

## Limits to write into §6.24 / §6.25

- Adjudication is an attestation set over a **deterministic** claim. It says nothing about non-checkable evidence kinds.
- Bonds price spam; they do not calibrate what a bond should be.
- Proposer and reviewer sets are chosen by whoever deploys. A 2-of-3 raises the colluding-key count from 1 to 2; it does not remove trust.
- Funds still go to one treasury address (`proposers[0]`). A pro-rata split is future work.
- The PoC does not slash the arbiter for a rejected proposal beyond forfeiting `slashBond`.

## Files

| File | Change |
|---|---|
| `contracts/src/StakeLock.sol` | state machine, bonds, review set, `adjudicate`, `verdictOf`; constructor grows |
| `scripts/run-stake-sample.mjs` | two new blocks (24, 25) on the same anvil instance |
| `results/experiment-run-canonical.json` | append `24-challenge-adjudication`, `25-multisig-adjudication` |
| `scripts/verify-submission.mjs` | require both ids |
| `docs/STATUS.md`, `docs/REPRODUCTION.md`, `docs/threat-model.md`, `docs/protocol-spec.md`, `paper/Agentrust-Libp2p.md` §6.24–§6.25 + §7.1, `README.md`, `AGENTS.md` | record the measured rows and the limits |

## Order of work

1. Contract state machine + `verdictOf`; `forge build` under 0.8.39; no behaviour change for scenarios 20–23 (they must still pass, with `slashBond: 0` defaults rejected — so scenarios 20–23 need a non-zero bond or an explicit `allowZeroBonds` flag only for the older flows).
2. Scenario 20 re-run must stay green: it is the regression that the new bonds do not break the simple path.
3. Scenario 24 block, then 25.
4. Docs and paper sections; gate check.

## Addendum — reviewer stake (scenario 26)

Implemented and measured. `review` is payable and must carry `reviewerBond`; the bond is held per `(peerIdHash, reviewer)`. On `adjudicate`, reviewers whose vote matches the verdict are refunded and the losing side pays the treasury; a lapsed round refunds everyone, so a round that never decided punishes nobody.

What this fixes: a review vote now costs the voter when it is on the losing side, which the earlier design lacked.

What it does not fix, and must stay in the paper: a captured quorum wins and keeps its bonds; a 1-of-1 reviewer can never be contradicted; the bond is flat rather than proportional to the bond at risk; and the reviewer set is still chosen at deployment.
