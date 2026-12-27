# Scenario 32 design — referees that pay their own bond

Status: **[MEASURED] on anvil** (row `32-independent-referees`). Row 31 and row 29 still carry
`signerIndependence: "not claimed"` because one deployer generated and funded every actor key. This
scenario is the first one where the deployer funds no referee at all, and it ships the operator-side
CLI so real referees can join and vote with their own keys.

## The gap

Rows 29 and 31 admitted the same limit in their own metrics: the deployer key generated the ten
actor keys and sent them a float, so one wallet held every voting key. The contract enforces
thresholds between keys, not independence between people; the runs proved mechanics, not operators.

## What changed

1. **`scripts/referee.mjs`** — the operator-side path. A referee runs it on their own machine with
   `REFEREE_PRIVATE_KEY` in their own environment:
   `status`, `join`, `leave`, `draw --hash`, and
   `vote --hash --evidence --uphold|--reject [--set 1|2]`. It never prints a key and never receives
   funds from the harness. `join()` sends the referee's own bond from the referee's own balance.
2. **`STAKE_REFEREE_PKS`** on `npm run experiment:stake:public:multisig`. Six comma-separated keys
   (five registry members and one leaver) supplied from outside: the script does not generate them
   and does not fund them, and the row records `externalRefereeKeys: 6`,
   `signersFundedByDeployer: 4` (the non-referee actors) and a `signerIndependence` string that says
   funding independence, not separate machines.
3. **Row 32** on anvil: a fresh registry deployment where the five referees are distinct accounts
   that join with their own bond from their own prefunded balance, the deployer sends no transfer to
   any of them (`deployerFundedReferees: 0`), one referee joins and leaves, a split 2-of-3 verdict
   draws three of them, a non-drawn referee is refused as `not reviewer`, one of three is
   `review pending`, two of three settle, and `balance == Σ accountedFor + Σ registryStake`.

## Measured (anvil, row 32)

| Check | Field |
|---|---|
| no transfer from the deployer to a referee; each join sent by the referee | `deployerFundedReferees: 0`, `refereesSelfFunded: true` |
| five referees in the registry | `refereeRegistryFilled: true` |
| one referee joined and left with the bond back | `refereeLeaveClean: true` |
| no draw before the verdict, three drawn after it | `refDrawnAfterVerdict: true` |
| all three drawn from the referee set | `refDrawnFromReferees: true` |
| a non-drawn referee refused as `not reviewer` | `refOutsiderRefused: true` |
| one of three `review pending` | `refQuorumRequired: true` |
| two of three settled | `refSetSettles: true` |
| `balance == Σ accountedFor + Σ registryStake` | `balanceConserved: true` |

## Browser panel and live round

`docs/index.html` (section **Referee**, on the GitHub Pages site) is the same path with a wallet:
read `docs/referee.json` → `registrySize`, `reviewerBond`, `drawSize`, `posthocThreshold`, your bond,
`drawnOf`, `verdictOf`; then the visitor's own wallet sends `join()`, `review2(hash, evidence, bool)`
and `adjudicate(hash)`. Each button preflights with `eth_call` so the contract's own revert reason is
shown before a wallet prompt (`not reviewer`, `review pending`, `already joined`). No key is entered
on the page and there is no server.

`npm run experiment:referee:open` is the maintainer side: deploy, write `referee.json`, wait for
three joiners, open the dispute and draw from the joined registry.

Who does what:

| Step | Acted by | Call | When it is enabled |
|---|---|---|---|
| Join the pool | any visitor | `join()` + 0.00005 ETH | round is `waiting_for_registry` or `vote_open` |
| Vote | only the three drawn wallets | `review2(hash, evidence, bool)` + same bond | phase `vote_open` and your address is in `drawnOf(hash)` |
| Settle | anyone | `adjudicate(hash)` | once two of the three drawn have voted |

The page is static and never runs the maintainer script; the script writes `docs/referee.json`, which
is committed so the shared page points at the live round. No CI/CD is required. `sepolia.base.org` sets
`access-control-allow-origin` for the GitHub Pages origin only, so reading from the page works on
GitHub Pages and falls back to the wallet's own RPC when one is connected.

## Honest reading

- Every referee account still lives on one anvil node driven by one script. This is **funding
  independence**, not independent operators: the row's own `signerIndependence` field says the
  operator claim is not made.
- `STAKE_REFEREE_PKS` is supplied through the harness process, so it records that the deployer did
  not generate or fund the keys. It does not prove which machine sent them.
- The real test is five people running `scripts/referee.mjs` themselves against a deployed
  contract. The CLI is that path; the row is only the plumbing and the bond accounting.
- The registry majority and the block-randomness draw limits of §6.30 are unchanged.
