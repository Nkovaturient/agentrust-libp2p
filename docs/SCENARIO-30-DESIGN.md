# Scenario 30 design — a live reviewer registry and a second set drawn after the verdict

Status: **[MEASURED] on anvil and on Base Sepolia.** Rows `30-registry-draw` (anvil) and
`31-stake-public-draw` (public testnet, contract `0x68ef20343c834bb9dd575339deb300ef6fa0f3d5`,
block 76901819) in `results/experiment-run-canonical.json`; paper §6.30–§6.31; gate requires 31 rows.

Rows 27 and 28 left two limits: the second reviewer set was a constructor argument, so a captured
deployment captured both sets, and row 29 admitted `signerIndependence: "not claimed"` because one
deployer funded every actor key. This scenario removes the first and prices the second.

## The two constructor arguments

`StakeLock` gained `drawSize` and `posthocThreshold` (arguments 14 and 15). Both zero is the
scenario 20–29 behaviour: a static `reviewers2` set, no registry.

## Registry

`join()` is payable: anyone may join with their own bond, and the bond is recorded per member
(`registryStake`). `leave()` returns it and removes the member. `registrySize()` is public.
Membership is not chosen by the deployer — the `join` transaction is sent by the member.

A registry bond is held for membership, not for a dispute, so it is not part of
`accountedFor(peerIdHash)`. In the run it is the accounting surplus: `balance == Σ accountedFor + Σ
registryStake`.

## Draw

When a split first-level verdict escalates (`adjudicate`) or an appeal reopens the round
(`appeal`), and `drawSize > 0` with at least `drawSize` members, the second set is drawn from the
registry at that moment. The draw is a seeded Fisher–Yates over registry indices:

```
seed = keccak256(abi.encode(peerIdHash, evidence, block.prevrandao, block.timestamp))
```

No member picks who reviews this dispute; the seed is the round's own recorded state plus the
block's randomness and time. A recorded draw is stored (`drawnOf(peerIdHash)`), so leaving the
registry afterwards does not remove a reviewer from a live round — it only affects future draws.
The drawn set is cleared when the round ends.

`review2` accepts a member of the static second set or a member drawn for this hash. The second
level's threshold is `posthocThreshold` when a draw exists, otherwise `reviewer2Threshold`.

## Measured

Deployment: 2-of-3 proposers, 2-of-3 first reviewer set, no static second set, `drawSize = 3`,
`posthocThreshold = 2`. Five members joined with their own bond; a sixth joined and left.

| Check | Result |
|---|---|
| five members joined with their own bond, each `join()` sent by that member | `joinedBySelf`, `registryFilled` |
| a member joined and left, bond returned, set shrank | `leaveRefundsBond` |
| no draw before the verdict, three drawn after it | `drawnAfterVerdict` |
| the three are distinct and all from the registry | `drawnDistinct`, `drawnFromRegistry` |
| a registry member who was not drawn is refused as `not reviewer` | `outsiderRefused` |
| one of three drawn cannot decide (`review pending`) | `drawnQuorumRequired` |
| two of three settled the bond | `drawnSetSettles` |
| `balance == Σ accountedFor + Σ registryStake` | `balanceConserved` |

## Limits (in the paper and threat model)

- The seed is `prevrandao` + `timestamp` + the round's own state. A miner or validator with control
  of both blocks in the draw window can bias which members are drawn; it is not a VRF.
- An adversary who holds most registry bonds still dominates the draw. The registry raises the
  price of a captured second set; it does not remove capture.
- Membership is open, so a griefer can join and be drawn. Drawn reviewers still post
  `reviewerBond` per vote, and a losing verdict forfeits it.
- `leave()` is allowed while a round is running; the recorded draw is unchanged, so leaving does
  not exit a live dispute.
- The registry is per deployment. Two deployments have two registries and no shared membership.

## Public sample

Row 31 runs this same path on Base Sepolia with `drawSize = 3`, `posthocThreshold = 2` and no appeal
window: five members join, one leaves, three distinct members are drawn after the split verdict, a
non-drawn member is refused as `not reviewer`, one of three is `review pending`, two of three settle.
It carries the same `signerIndependence: "not claimed"` note — ten actor keys were generated and
funded by one deployer — so it proves the draw runs on a real chain, not that the signers are
independent.

## Not changed

Scenarios 20 and 23–29 re-ran green with the two new constructor arguments; rows 22 and 29 pass
`drawSize = 0`, `posthocThreshold = 0`.
