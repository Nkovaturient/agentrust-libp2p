# Reproducing AgentTrust experiments

HTTP in Docker is lab orchestration only. Trust bytes are signed capability tokens and signed GossipSub revocation events.

Roadmap items that are **not** solved: stake or proof-of-work Sybil cost, shared root-of-trust directories, reputation, key rotation, and zero-knowledge proofs. Local scenarios 06 (issuance limit, §6.6), 07 (root allowlist, §6.7), 08 (transitive issuance, §6.8), and 09 (chain disclosure, §6.9) are **[MEASURED]** in the canonical JSON. Scenario 09 counts Peer IDs on the presented chain; it is not a zero-knowledge proof. Stake, shared root directories, reputation, and key rotation remain unsolved. A JSONL revocation log and a loopback split/heal test exist; scenarios 01–05 still use the in-memory registry. Tracker: `docs/STATUS.md`.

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

`npm run verify` runs the unit tests, then one local experiment (`npm test` and `node packages/experiments/runner.js`). Expect 40 tests and nine local `PASS` lines (`01` through `09`). The committed canonical file records scenarios 01–09 (01–05 from the original spine run; 06–09 appended).

Open the committed evidence, not only the new timestamped file:

- `results/experiment-run-canonical.json` — `mode`, `summary.allPassed`, scenario `id`s
- Scenario `02-revocation-timing` — `metrics.propagationMs`
- Scenario `01-delegation-chain` — `metrics.depths` entry for depth 8, field `verifyMs`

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
