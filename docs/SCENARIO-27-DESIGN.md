# Scenario 27 and 28 design — escalated review and an appeal window

Status: **both [MEASURED] on anvil, and this ABI is now [MEASURED] on Base Sepolia as row 29.** The committed public row 22 is the older 1-of-1 deployment of the same contract with an empty second set and zero windows. Rows `27-escalated-review` and `28-appeal-window` in `results/experiment-run-canonical.json`; paper §6.27–§6.28. The deploy-time second set described here is replaced by the registry draw of scenario 30 when `drawSize > 0`.

This closes the quorum-capture gap left by scenario 26 (a captured 2-of-3 won and kept its bonds) with two mechanisms, both constructor parameters of `StakeLock`, so the existing deployments behave as before (`reviewers2 = []`, `appealWindow = 0`).

## 1. Escalation on a split verdict (scenario 27)

**Rule.** When the first reviewer set reaches a verdict that is not unanimous — at least one approve and one reject — and a second reviewer set exists, `adjudicate` does not settle: it refunds the first-level reviewer bonds, resets the counters, and moves the round to the second set (`state = ESCALATED`, new `reviewUnlock = now + reviewWindow`). The second set votes through `review2` with its own threshold. A unanimous first-level verdict settles directly.

**Why this and not a bigger bond.** A captured 2-of-3 no longer settles on its own: the honest dissent forces escalation, and the second set needs 3 of 5 keys. This changes the *outcome*, not just the price.

**Measured.** Deployment: 2-of-3 first set, disjoint 3-of-5 second set.

| Check | Result |
|---|---|
| 2 approve + 1 reject at level 1 escalates (`state = 4`) | `splitEscalated` |
| 2 of 5 at level 2 can't decide (`review pending`) | `secondSetQuorumRequired` |
| 3 of 5 settles | `escalatedSettles` |
| unanimous level-1 verdict settles without escalation | `unanimousNotEscalated` |
| `balance == Σ accountedFor` over both bonds | `balanceConserved` |

**Limits (in the paper and threat model).** The second set is chosen at deployment — a captured deployment captures both sets; scenario 30 draws it from a live registry after the verdict instead. Escalation happens once, not recursively. A 3-of-5 capture still wins.

## 2. Appeal window (scenario 28)

**Rule.** When `appealWindow > 0` an upheld verdict does not move funds: `state = APPEALABLE`, `finalAt = now + appealWindow`. Inside the window anyone may `appeal(hash, evidence)` with `appealBond`, which reopens the round in the second reviewer set (`state = ESCALATED`). Without an appeal, `finalize` pays out after `finalAt`. A rejected or lapsed appeal refunds the appellant and forfeits the proposer's slash bond; a failed appeal (upheld again) forfeits the appellant's bond to the treasury.

**Measured.** Deployment: 3600 s window, 0.002 ETH appeal bond, 3-of-5 second set.

| Check | Result |
|---|---|
| upheld verdict leaves funds in the lock (`state = 5`) | `verdictHeldInWindow` |
| `finalize` before the window closes reverts `appeal window open` | `finalizeBeforeWindowRefused` |
| `appeal` without the bond reverts `appeal bond` | `appealRequiresBond` |
| a bonded appeal reopens review (`state = 4`) | `appealReopensReview` |
| the reopened 3-of-5 set rejects → slash cancelled | `appealRejectionCancels` |
| an unappealed verdict finalizes after the window (`state = 3`) | `finalizeAfterWindow` |
| `balance == Σ accountedFor` over both bonds | `balanceConserved` |

**Limits.** One appeal, not iterate. The window is a delay, not a court: it gives a second set one chance to look. A captured second set defeats it, and a griefer can burn the window with a bonded appeal whose bond is forfeited only if the appeal fails.

## Constructor

`StakeLock(proposers[], proposerThreshold, reviewers[], reviewerThreshold, reviewers2[], reviewer2Threshold, disputeWindow, reviewWindow, appealWindow, slashBond, challengeBond, reviewerBond, appealBond)`.

`via_ir = true` is required (the settlement paths hit the stack limit without it). Empty second set and zero windows reproduce the scenario 20–26 behaviour exactly.

## Not changed

Scenarios 20 and 23–26 re-ran green with the new constructor. `accountedFor` now also counts second-set stakes and the appeal bond, and the balance invariant is checked inside rows 27 and 28 as well.
