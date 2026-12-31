# Reproducing AgentTrust experiments

HTTP in Docker is lab orchestration only. Trust bytes are signed capability tokens and signed GossipSub revocation events.

Roadmap items that are **not** solved: stake with a real on-chain asset, shared root-of-trust directories, gossiped reputation, libp2p Peer ID rotation, a zero-knowledge proof of an Ed25519 chain, and a revocation loss rate. Local scenarios 06–15, 17–19, and 21, plus one public-path delay (16) and one anvil stake sample (20), are **[MEASURED]** in the canonical JSON. Scenario 12 rejects a redacted Ed25519 chain. Scenario 13 is an o1js proof of a separate two-signature chain. Scenario 14 is a loopback mesh split. Scenario 15 is challenge-bound issuance work (8-bit smoke test), not economic Sybil. Scenario 16 is one public-path delay sample. Scenario 17 is one loopback peer that recorded a revocation and did not relay it. Neither 16 nor 17 is a loss rate. Scenario 18 measures the same SHA-256 nonce search at 18 bits over 20 searches on one CPU (20 completed, 0 expired, median 54.298 ms, min 1.532, max 379.014): a bigger smoke test, not a difficulty wall and not stake. Scenario 19 gates root issuance on a slashable lock held in an in-process registry. Scenario 20 is one sample of the same gate against `contracts/src/StakeLock.sol` on anvil, appended by `npm run experiment:stake` (foundry required, not part of `npm run experiment`). A JSONL revocation log and a loopback split/heal test exist; scenarios 01–05 still use the in-memory registry. Tracker: `docs/STATUS.md`.

## Prerequisites

- Node.js 22 or newer
- npm
- Docker and Docker Compose, only for the optional mesh run

The GitHub repository is [Nkovaturient/agentrust-libp2p](https://github.com/Nkovaturient/agentrust-libp2p). After clone, the directory name is `agentrust-libp2p`. The npm package name inside the tree is `agentrustweave-libp2p`. Do not rename it.

## Recording path (about 5–8 minutes)

```bash
git clone https://github.com/Nkovaturient/agentrust-libp2p
cd agentrust-libp2p
npm install
npm run verify
```

`npm run verify` runs the unit tests, then one local experiment (`npm test` and `node packages/experiments/runner.js`). Expect 66 tests and local `PASS` lines `01` through `15`, and `17`, `18`, `19`, `21`. It checks that the canonical file has at least 32 scenarios and that it includes `16-wan-revocation-delay`, `17-revocation-drop`, `18-issuance-cost`, `19-stake-gate`, `20-stake-sample`, `21-slash-evidence`, `23-arbiter-threshold`, `24-challenge-adjudication`, `25-multisig-adjudication`, `26-reviewer-stake`, `27-escalated-review`, `28-appeal-window`, `29-stake-public-multisig`, `30-registry-draw`, and `31-stake-public-draw`, and `32-independent-referees`. It does not dial the public host again. The committed canonical file holds 32 rows: 01–21 and 23–28 and 30, plus the three Base Sepolia rows 22, 29 and 31 (01–05 from the original spine run; 06–19 and 21 appended locally; 20 and 23–28 and 30 and 32 anvil samples). Rows 22, 29 and 31 come from their own scripts and are already in the committed file, so a checkout that never runs a public sample still passes.

`npm run experiment:wan` is the public-path sample. It reads `AGENTRUST_WAN_DIAL` and refuses a loopback or private address. The issuer is `npm run experiment:wan-issuer` with `ANNOUNCE_ADDR` set to that same public `/ip4/.../tcp/<port>/ws` multiaddr. One passing run is scenario 16. It is not part of `npm run experiment`.

Open the committed evidence, not only the new timestamped file:

- `results/experiment-run-canonical.json` — `mode`, `summary.allPassed`, scenario `id`s
- Scenario `02-revocation-timing` — `metrics.propagationMs`
- Scenario `01-delegation-chain` — `metrics.depths` entry for depth 8, field `verifyMs`
- Scenario `18-issuance-cost` — `metrics.workBits`, `metrics.trials`, `metrics.expired`, `metrics.findMs`
- Scenario `19-stake-gate` — `metrics.unstakedRejected`, `metrics.expiredRejected`, `metrics.slashedExistingRejected`, `metrics.rejectReasons`
- Scenario `20-stake-sample` — `metrics.chainId`, `metrics.contract`, `metrics.blockNumber`, `metrics.bondWei`, `metrics.evidenceHash`
- Scenario `21-slash-evidence` — `metrics.evidenceHash`, `metrics.rejectReasons`, `metrics.disputeWindowExercised`
- Scenario `23-arbiter-threshold` — `metrics.thresholdRefusedEarlySettle`, `metrics.thresholdSettled`, `metrics.challengeBlocksSettle`
- Scenario `24-challenge-adjudication` — `metrics.rejectVerdictCancels`, `metrics.approveVerdictSettles`, `metrics.lapsedReviewCancels`, `metrics.slashBondWei`
- Scenario `25-multisig-adjudication` — `metrics.oneProposerRefused`, `metrics.oneReviewerRefused`, `metrics.setsDisjoint`, `metrics.twoReviewersSettle`
- Scenario `26-reviewer-stake` — `metrics.bondRequired`, `metrics.losingReviewerForfeited`, `metrics.reentrantReviewerBlocked`, `metrics.balanceConserved`
- Scenario `27-escalated-review` — `metrics.splitEscalated`, `metrics.secondSetQuorumRequired`, `metrics.escalatedSettles`
- Scenario `28-appeal-window` — `metrics.verdictHeldInWindow`, `metrics.appealReopensReview`, `metrics.appealRejectionCancels`, `metrics.finalizeAfterWindow`
- Scenario `22-stake-public-sample` — `metrics.chain`, `metrics.confirmations`, `metrics.gasUsed*`, `metrics.latencyMs`

`npm run experiment:stake` re-writes only the `20-stake-sample` row:

```bash
npm run experiment:stake      # anvil + forge + cast on PATH; appends 20, 23–28 and 30
```

Contracts need `via_ir = true` (set in `contracts/foundry.toml`).

One Base Sepolia sample (scenario 22). Needs a funded testnet key; nothing is written to disk:

```bash
export BASE_SEPOLIA_RPC=https://sepolia.base.org
export STAKE_DEPLOYER_PK=...        # never commit this; .env is gitignored
# optional: STAKE_ARBITER_ADDR, STAKE_CONFIRMATIONS (default 2)
npm run experiment:stake:public
```

A local RPC is only accepted with `STAKE_ALLOW_LOCAL_RPC=1`, and the row is then marked `base-sepolia-fork`.

Base Sepolia parity for the scenario 27/28 contract (row 29). Same key and RPC; it generates nine
actor keys in-process and funds each from the deployer, so give the deployer about 0.02 ETH of
headroom. It also needs to sit out the appeal window (default 60 s):

```bash
npm run experiment:stake:public:multisig
# optional: STAKE_APPEAL_WINDOW, STAKE_REVIEW_WINDOW, STAKE_DISPUTE_WINDOW,
#           STAKE_SLASH_BOND_ETH, STAKE_CHALLENGE_BOND_ETH, STAKE_REVIEWER_BOND_ETH,
#           STAKE_APPEAL_BOND_ETH, STAKE_ACTOR_FLOAT_ETH, STAKE_MIN_HEADROOM_ETH
```

Row 22 (the 1-of-1 sample) still deploys the same contract with an empty second set, zero windows,
and `drawSize = 0`, which reproduces the 20–26 behaviour.

### Live referee round (browser panel)

`npm run experiment:referee:open` runs on your machine (GitHub Pages cannot run Node): it deploys a
registry contract (`drawSize = 3`, `posthocThreshold = 2`, 7-day review window), writes
`docs/referee.json`, waits until at least three people join from the page, then locks, slashes,
challenges, splits the first-level review and calls `adjudicate` so the second set is drawn from
whoever joined. It rewrites `docs/referee.json` with the dispute hash and the drawn list; commit it so
the shared page points at the round.

The page (`docs/index.html`, section **Referee**) is static: it reads the contract over
`https://sepolia.base.org` and the visitor's wallet signs `join()`, `review2()` and `adjudicate()`.
Join is open while the round is live; vote is enabled only for the three drawn wallets; settle is open
to anyone once two of the three voted. No key or transaction is ever handled by a server, and no CI is
needed.

### Measured row 31 (Base Sepolia, 2026-12-26)

The scenario 30 registry draw on a public chain. Same key and RPC as row 29; the draw row deploys
with `drawSize = 3`, an empty static second set and no appeal window, so it settles straight after
the drawn verdict. The deployer funds ten actor keys (0.0005 ETH each by default, which is the real
cost — those keys are discarded), so keep about 0.01 ETH of headroom.

```bash
export BASE_SEPOLIA_RPC=https://sepolia.base.org
export STAKE_DEPLOYER_PK=...
export STAKE_APPEAL_WINDOW=0        # the draw row settles after the drawn verdict
export STAKE_DRAW_SIZE=3
export STAKE_POSTHOC_THRESHOLD=2
export STAKE_ACTOR_FLOAT_ETH=0.0005
npm run experiment:stake:public:multisig    # appends 31-stake-public-draw
```

Measured: contract `0x68ef20343c834bb9dd575339deb300ef6fa0f3d5`, head block 76901819, 2
confirmations, node v24.10.0. Deploy 776 ms, ten funding transactions 26.4 s, settlement 21.1 s.
Five registry members joined with their own bond (0.00025 ETH total held by the contract), one
joined and left, three distinct members were drawn after the split verdict, a non-drawn member was
refused as `not reviewer`, one of three was `review pending` and two of three settled.

### Measured row 29 (Base Sepolia, 2026-12-24)

One run against `https://sepolia.base.org`, contract `0xe6da95287a4c0209eaf339005b03f66046b62135`,
head block 76061207, 2 confirmations, node v24.10.0: 2-of-3 proposers, 2-of-3 first reviewer set,
disjoint 3-of-5 second set, dispute window 3600 s, review window 1800 s, appeal window 60 s, bonds
0.0001 / 0.0001 / 0.00005 / 0.0001 ETH (slash / challenge / reviewer / appeal). Deploy latency
836 ms; 9 actor funding transactions 20.4 s; the 25 settlement transactions 35.4 s total (1 deploy + 9 funding + 25 settlement = 35 transactions).

One wallet, eleven signers — how the multisig is enforced with a single funder:

- The deployer only **funded** the ten other addresses (gas + bonds). It never votes for them:
  `slash` / `review` / `review2` / `appeal` read `msg.sender`, and `StakeLock` refuses a sender
  outside the constructor sets (`not reviewer`), a second vote from the same key (`already
  approved` / `already reviewed`), and a vote after the round closes.
- So the deployer cannot reach 2-of-3 alone, cannot carry the split 2-of-3 to a verdict, and
  cannot decide the 3-of-5 set. That is what the row asserts (`secondSetQuorumRequired`,
  `appealRejectionCancels`).
- Honest limit: the nine actor keys were generated in the same process, so one operator still
  holds all of them. The run proves the *threshold mechanics* on a public testnet, not signer
  independence. A real deployment needs operators who do not share a funder or a key store.

Five-run medians (optional, longer):

```bash
npm run experiment:bench
```

That rewrites `results/bench-summary.json` and `results/bench/`. The paper cites the committed copies of those files.

## Optional Docker path

```bash
docker compose -f docker/docker-compose.yml up --build --abort-on-container-exit --exit-code-from runner
```

The runner writes `results/experiment-run-<timestamp>.json` on the host (`mode` is `docker`). The committed Docker evidence is `results/experiment-run-canonical-docker.json`.

On 2026-10-29 the local gate passed (`npm test`, one experiment run, and `npm run experiment:bench`, Node v24.10.0, 5/5). Docker Compose was not re-run that day: the Docker daemon was not running. The last successful Docker evidence remains the committed canonical Docker file (5/5, run `2026-10-26T14-20-08-270Z`).

Testnet seeds in `docker/config/*.env` are public labels, not secrets. Regenerate them with `npm run docker:env`.

## Evidence on GitHub

- https://github.com/Nkovaturient/agentrust-libp2p/blob/main/results/experiment-run-canonical.json
- https://github.com/Nkovaturient/agentrust-libp2p/blob/main/results/bench-summary.json
- https://github.com/Nkovaturient/agentrust-libp2p/blob/main/results/experiment-run-canonical-docker.json
- Paper: https://github.com/Nkovaturient/agentrust-libp2p/blob/main/paper/Agentrust-Libp2p.md

Form copy for the same links: `docs/SUBMISSION_TRACK4.md`.
