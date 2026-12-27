<p align="center">
  <img src="assets/atl.png" alt="AgenTrust mark: five peer nodes linked by a teal chain around a brass seal" width="180" />


<h1 align="center">AgenTrust-Libp2p</h1>

</p>
<p align="center">
  <img alt="Requires Node.js 22 or newer" src="https://img.shields.io/badge/node-%3E%3D22-339933?logo=nodedotjs&logoColor=white" />
  <a href="https://libp2p.io"><img alt="libp2p 2.x" src="https://img.shields.io/badge/libp2p-2.x-0ea5e9" /></a>
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-6b7280" />
  <a href="https://libp2p.tech/research-track"><img alt="Devcon 8 Track 4" src="https://img.shields.io/badge/Devcon%208-Track%204-7c3aed" /></a>
</p>

<p align="center">
  <a href="https://www.loom.com/share/ff79c48e253043fabf9a7771cfb0f1b5"><img alt="Founder's intro, 2 minutes" src="https://img.shields.io/badge/Founder's%20intro-2%20min-625DF5?logo=loom&logoColor=white" /></a>
  <a href="https://www.loom.com/share/fc61506680f74fe9956b5182ac808402"><img alt="Live demo" src="https://img.shields.io/badge/Live%20demo-Loom-625DF5?logo=loom&logoColor=white" /></a>
  <a href="https://nkovaturient.github.io/agentrust-libp2p/"><img alt="GitHub Pages visual arc" src="https://img.shields.io/badge/Visual%20arc-GitHub%20Pages-1D9E75?logo=githubpages&logoColor=white" /></a>
  <a href="https://github.com/Nkovaturient/agentrust-libp2p/blob/main/paper/Agentrust-Libp2p.md"><img alt="Draft research paper" src="https://img.shields.io/badge/Draft%20paper-markdown-0F6E56" /></a>
  <a href="https://docs.google.com/presentation/d/1f49FwhkMlMkBmtAV75iOVLq6OwUghXA_/edit?usp=sharing&ouid=108746493474785450440&rtpof=true&sd=true"><img alt="Pitch deck" src="https://img.shields.io/badge/Pitch%20deck-Slides-F4B400?logo=googleslides&logoColor=white" /></a>
</p>

> **Track 4 — Agentic Trust Structures** · libp2p Resilient Networking Research Track · Devcon 8 Mumbai 2026

<p align="center">
  <img src="assets/agentrust-banner.jpg" alt="Five peers in a weave, a capability chain across issue, delegate, and verify, and a revoke that lifts off the mesh" width="880" />
</p>

<p align="center"><sub>Peer weave, then the grant: issue → delegate → verify. The last link lifts off: revoke.</sub></p>

## How a grant moves

libp2p already answers who the peer is. The chain below is what that peer may do, and how the grant is withdrawn.

```mermaid
flowchart TD
  issue["1. Issue: capability bound to a Peer ID"]
  delegate["2. Delegate: chain depth 1 to 8"]
  verify["3. Verify: local keys, no issuer dial"]
  decision{"Valid and not revoked?"}
  act["Peer may act"]
  deny["Reject: depth 9, splice, or forgery"]
  revoke["4. Revoke: issuer-signed GossipSub event"]
  registry["Local revocation registry"]

  issue --> delegate --> verify --> decision
  decision -->|yes| act
  decision -->|no| deny
  revoke --> registry --> verify
```

Research prototype + living paper: how **libp2p peers (and agent nodes on top of them)** can **authorize** each other without a central authority — using primitives libp2p already has (PeerID, Noise, GossipSub).

**Status:** active research — protocol, five measured experiment scenarios, and a five-container Docker testnet are in the repo. Nothing here is a final production spec.

---

## 1) What is this really about?

libp2p answers **“who is this peer?”** (authenticated Peer ID + encrypted channel). It does **not** answer **“what may this peer do on my behalf?”** — [libp2p Security Considerations](https://libp2p.io/docs/security-considerations/) puts **authorization** in the application layer.

**AgentTrust** is our experiment in that gap:

- **Capabilities** — signed, scoped permissions bound to Peer IDs  
- **Delegated trust** — linked tokens so permission can flow A → B → … → C  
- **Verifiable authorization** — any peer can verify an Ed25519 chain from the public key embedded in each issuer Peer ID, **without calling the root issuer** and without a key directory. Which Peer ID may be a root is opt-in verifier policy (`setTrustedRootIssuers`, scenario 07).
- **Revocation** — issuer-signed revoke events on **GossipSub**; verifiers keep one local registry. A JSONL path is optional. Scenarios 01–05 stay in memory.  

We are **not** claiming a full “trust stack” yet. Gossiped reputation, privacy-preserving proofs, economic Sybil resistance, and libp2p Peer ID rotation are **named, scoped-out follow-ons** (paper §7, threat model §4–5). Scenario 10 covers one presented subject rotation only. Scenario 11 is a local capability score.

```
  Identity (libp2p)          Authorization (AgentTrust — this repo)
  ─────────────────          ───────────────────────────────────────
  PeerID + Noise      →      capability token + chain verify
  GossipSub transport →      revocation topic (not auth by itself)
```

---

## 2) What am I experimenting and proving?

**Primary claim (go deep here):** decentralized **capability-based authorization** on libp2p — issue, delegate (depth ≤ 8), verify offline, revoke via gossip.

| Track-4 theme | In this repo now | Measured in paper §6 / canonical JSON |
|---------------|------------------|------------------------------|
| Capabilities | `capability.js`, `TrustManager` | Structured metrics per scenario |
| Delegated trust | `delegation.js`, scenario 01/04 | Depths **1–8** accepted, **depth 9 rejected**, per-depth verify timings; spliced/tampered chains rejected |
| Verifiable authorization | Chain verify, no issuer dial at verify time. Ed25519 issuer key comes from the Peer ID; opt-in root allowlist | `verifierConnectedToIssuer` is `false` (scenario 01). Scenario 07 rejects `untrusted root issuer` |
| Revocation | `revocation.js` + GossipSub topic. Optional JSONL log and `syncRevocations` after a split | Pre/post accept/reject; **propagationMs** (local + Docker mesh); concurrent revoke (scenario 05). Partition heal is a loopback Jest test, not a §6 row |
| Sybil resistance | Crypto (`sybil.js`, scenario 03); opt-in issuance work (15, cost at 18 bits in 18); opt-in stake gate on roots (19, 20), slashing evidence (21), 2-of-3 proposer threshold (23), challenge adjudication (24, 25), staked reviewers (26), escalated review (27), appeal window (28) | Forgery / theft rejected. Work is CPU cost (median 54.298 ms at 18 bits). Stake is a local registry plus one anvil sample; evidence proves a double issue only |
| Reputation | Local score after a verified chain | Scenario 11: one point per token; stranger score stays 0. Gossip topic is unused |
| Identity continuity | Not implemented | Key rotation breaks old tokens — documented limitation |
| Privacy | Ed25519 disclosure; separate o1js proof | Scenario 09 counts Peer IDs. Scenario 12 rejects a hidden Peer ID. Scenario 13 proves a two-signature Pasta-curve chain and hides the intermediate key |

**Execution modes (`AGENTRUST_MODE`):**

- **local** (default) — five in-process libp2p nodes (`npm run experiment`) for fast CI and bench medians.  
- **docker** — separate containers, **real** inter-container GossipSub for revoke; runner uses **HTTP only to orchestrate** experiments (issue/delegate/verify/revoke commands), **not** as the trust protocol. The control API is unauthenticated and meant for the private compose network only.

### Architecture

```mermaid
flowchart TB
  subgraph localMode [Local mode]
    RunnerLocal[runner.js]
    RunnerLocal --> InProcessAgents[5 in-process libp2p agents]
  end
  subgraph dockerMode [Docker mode]
    RunnerDocker[runner.js AGENTRUST_MODE=docker]
    RunnerDocker -->|HTTP control| IssuerC[issuer container]
    RunnerDocker -->|HTTP control| DelegateeC[delegatee container]
    RunnerDocker -->|HTTP control| VerifierC[verifier container]
    RunnerDocker -->|HTTP control| AttackerC[attacker container]
    IssuerC --> BootstrapC[bootstrap p2p + /health]
    DelegateeC --> BootstrapC
    VerifierC --> BootstrapC
    AttackerC --> BootstrapC
    IssuerC -.GossipSub revocation.-> VerifierC
  end
  Scenarios[scenario-01..05] --> AgentIface[Agent adapter interface]
  AgentIface --> InProcessAgents
  AgentIface --> RemoteAgents[RemoteTrustManager HTTP client]
```

- Local and Docker agents share one scenario signature (`runScenarioXX({ issuer, delegatee, verifier, attacker })`). In Docker, `trustManager` is an HTTP client of the same methods (`packages/experiments/lib/`). That HTTP API is lab control only.

---

## 3) Am I on the right track?

**Yes, for Track 4’s core ask** — libp2p maintainers describe the same split: authenticate with Peer ID, **build authorization on top** ([security docs](https://libp2p.io/docs/security-considerations/)). The [Resilient Networking Track 04](https://libp2p.tech/research-track) explicitly calls for **delegated trust chains** and **webs of capabilities**; ZK reputation is aspirational there too.

**Honest boundaries:**

- GossipSub **signs** pubsub messages; it does **not** grant capabilities. Our revoke path uses gossip; **trust decisions** stay in `TrustManager.verify()`.  
- **Sybil** at libp2p layer = cheap Peer IDs ([same docs](https://libp2p.io/docs/security-considerations/)). We prove **forgery fails**; we do **not** prove **issuance policy** against millions of new identities.  
- **Docker** proves **multi-process** mesh behavior, not WAN latency or country-scale partitions (paper §7.1).

---

## 4) Vision, methodology, is the route valid?

**Vision:** Trust-as-infrastructure for **agent-native** libp2p — agents act only when a **verifiable delegation chain** says they may, and grants can be **withdrawn** through the same mesh they already use.

**Methodology:**

1. Spec + threat model (`docs/`) — revised as we learn.  
2. Minimal PoC (`packages/trust`, `packages/node`).  
3. **Reproducible scenarios** with JSON metrics (`packages/experiments`, `results/`).  
4. **Dual harness** — local for statistics; Docker for distributed revoke path.  
5. Paper updated only when runs support a claim (`[MEASURED]` vs `[PLANNED]`).

**Route validity:** Matches libp2p’s own guidance (app-layer authz on authenticated peers) and UCAN-style capabilities adapted to Peer IDs — without pretending HTTP orchestration or a 5-container LAN is production.

---

## FAQ (reviewers & maintainers)

**What should you know?**  
“We implement **application-layer authorization** on libp2p: Ed25519 capability tokens, transitive delegation (max depth 8), local verification without issuer round-trips, and GossipSub revocation. 

- Five scenarios already emit structured metrics on a local mesh and a Docker mesh. **Economic Sybil resistance**, **reputation**, and **zero-knowledge privacy** stay in paper §7. A chain of depth *d* shows the root issuer plus *d* subject PeerIDs to the verifier.”

**What’s novel vs UCAN / JWT / SPIFFE?**  
Not new cryptography — **integration**: same keys as Peer ID, revocation on **existing** GossipSub, evaluation on **js-libp2p 2.x** with open scenarios. Contribution is **evidence + spec** for agentic P2P, not a new token format war.

**Why HTTP in Docker?**  
Smallest way to run **separate libp2p processes** and still drive scenarios reproducibly. HTTP is **lab remote control**; trust bytes are signed tokens + gossip revocations. Documented as non-production API.

**Plain-language one-pager:** `docs/SUMMARY.md` — what this is, what was proved, what was not, in everyday words.  

**What’s implemented?**  
Trust package, shared experiment harness (`packages/experiments/lib/*`), nineteen local measured scenarios with structured metrics (depth 1–8 + depth 9 rejection, revocation timing, forgery/theft/extension attacks, chain-integrity negatives, concurrent revocation, issuer-local issuance flood, root-issuer allowlist, transitive issuance, chain disclosure, one-step subject rotation, local capability score, redacted-chain rejection, o1js hidden-chain proof, loopback revocation mesh split, challenge-bound issuance work, the measured 18-bit search cost: 20 of 20 completed, 0 expired, `findMs` median 54.298 ms, min 1.532 ms, max 379.014 ms, a stake gate that refuses an unstaked, expired, or slashed root, a slashing-evidence envelope over a double issue, a 2-of-3 proposer threshold with a dispute window, bonded challenge adjudication with one reviewer and with a disjoint 2-of-3 reviewer set, staked reviewers, escalated review on a split verdict, an appeal window, a live reviewer registry whose second set is drawn after the verdict, and reentrancy-safe settlement verified with a hostile reviewer contract, plus samples of that gate against a real `StakeLock.sol` contract on anvil and on Base Sepolia (row 22: 1-of-1; row 29: the full 2-of-3 → 3-of-5 escalated, appeal-window contract, contract `0xe6da95…2135`, block 76061207), one public-path revocation delay (scenario 16: `propagationMs` 212.035, `pathRttMs` 206.395, one sample), one loopback peer that recorded a revocation and did not relay it (scenario 17, 4 suppressed forwards), `AGENTRUST_MODE=local|docker` (Docker runs 01–05), a Docker mesh with deterministic testnet identities, 62 unit tests, and a 5-run benchmark feeding paper §6.

**What must still be researched / proved (not in current plan scope)?**  
Shared/distributed root-of-trust (scenario 07 is verifier-local only); capture-resistant review (scenario 26 prices a losing vote, but a captured 2-of-3 wins and keeps its bonds; scenarios 15 and 18 are CPU cost, not economic Sybil); a revocation loss rate (scenario 17 is one loopback peer that received a revocation and did not relay it, not a loss rate); peer scoring tied to capabilities; a zero-knowledge proof of an Ed25519 delegation chain (scenario 13 proves a separate two-signature o1js chain); rotating the libp2p Peer ID itself (scenario 10 is one presented subject link). Tracker: `docs/STATUS.md`.

---

## Status (honest)

| Component | Status |
|-----------|--------|
| Protocol spec (draft) | ✅ Living doc |
| Core `TrustManager` + GossipSub revoke | ✅ In repo |
| Unit tests | ✅ Capability, delegation, Peer ID keys, revocation log, issuance limit, issuance work, root allowlist, transitive issuance, chain disclosure, subject rotation, capability score, redacted chain, o1js hidden chain, revocation mesh split, loopback partition, public-address guard, revocation drop, issuance work cost, stake gate, slashing evidence (62 tests) |
| Experiments + JSON metrics | ✅ Local 01–15, 17–19, and 21, one public-path delay, and anvil stake/arbiter samples (20, 23–28, 30, 32) in canonical JSON (32/32 passed); row 32 is referees that bond themselves, with no referee key generated or funded by the deployer (funding independence, not separate operators); three Base Sepolia samples: 31 is the registry draw (contract `0x68ef20343c834bb9dd575339deb300ef6fa0f3d5`, block 76901819), 22 is the older 1-of-1 deploy (gas 935992/68453/147666), 29 is the scenario 27/28 contract (2-of-3 proposers, 2-of-3 → 3-of-5 reviewers, 60 s appeal window, contract `0xe6da95287a4c0209eaf339005b03f66046b62135`, block 76061207); Docker still 01–05 |
| Docker distributed mesh + runner | ✅ `docker compose up` runs the suite end to end |
| Paper | ✍️ Draft — §6 reports measured results from the committed run files |

---

## Quick start

Requires Node.js 22 or newer (libp2p dependencies use `Promise.withResolvers`).

```bash
npm install
npm run verify              # tests + one local run; see docs/REPRODUCTION.md
npm run experiment          # local in-process 01–15, 17–19, 21; results/experiment-run-<timestamp>.json
npm run experiment:wan      # one public-path delay; needs AGENTRUST_WAN_DIAL
npm run experiment:bench    # 5 local runs; results/bench-summary.json
npm run experiment:stake    # anvil + forge + cast; rows 20, 23–28, 30 and 32
npm run experiment:stake:public  # Base Sepolia sample (22); needs a funded STAKE_DEPLOYER_PK
npm run experiment:stake:public:multisig  # Base Sepolia 27/28 ABI (29); STAKE_DRAW_SIZE=3 gives the draw (31)
npm run experiment:referee:open  # deploy a registry round, wait for 3 joiners, open the vote; writes docs/referee.json
```

### Live referee round (Base Sepolia testnet, no real funds)

The GitHub Pages site (section **Referee**) is a static page: no server, no key ever typed.

| Step | Who runs it | What happens |
|---|---|---|
| Join the pool | any visitor | wallet sends `join()` with its own 0.00005 ETH bond; `Leave` returns it |
| Open the vote | maintainer, locally | `npm run experiment:referee:open` deploys, waits for 3 joiners, files the dispute and draws 3 from the pool |
| Vote if drawn | only the 3 drawn wallets | `review2()` with the same bond, uphold or reject; 2 of 3 decide |
| Settle | anyone | `adjudicate()` once two of three voted |

The maintainer script writes `docs/referee.json`, which the page reads; commit that file to point the
shared page at the round. GitHub Pages cannot run Node, so the script never runs there — no CI/CD is
needed, it is one local command with your own funded key. The same path is available on the command
line: `node scripts/referee.mjs join|status|vote|draw|leave` with `REFEREE_PRIVATE_KEY`,
`STAKE_CONTRACT` and `STAKE_RPC`; `STAKE_REFEREE_PKS` on the public draw row takes six externally
supplied referee keys the script does not generate or fund.

The GitHub clone directory is `agentrust-libp2p`. The npm package name in this tree is `agentrustweave-libp2p`.

Form answers: `docs/SUBMISSION_TRACK4.md`.

Docker:

```bash
docker compose -f docker/docker-compose.yml up --build --abort-on-container-exit --exit-code-from runner
```

Testnet node identities derive from public seed labels in `docker/config/<role>.env` (testnet only, not secrets). Regenerate those files with `npm run docker:env`.

---

## References (starting set)

- libp2p — [Security Considerations](https://libp2p.io/docs/security-considerations/) (identity ≠ authorization; Sybil at app layer)  
- libp2p — [Peers / Peer ID](https://libp2p.io/docs/peers/)  
- [Resilient Networking — Track 04](https://libp2p.tech/research-track)  
- UCAN — [ucan-wg/spec](https://github.com/ucan-wg/spec)  
- GossipSub — Vyzovitis et al., arXiv:2007.02754  
- Agentic P2P — Wang et al., arXiv:2603.03753 · Inter-agent trust — Hu et al., arXiv:2511.03434  

**License:** MIT
