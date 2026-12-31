# AgentTrust: Decentralised Capability Delegation and Revocation for Autonomous libp2p Nodes

**Author:** Neha Kumari 
**Track:** Track 4 — Agentic Trust Structures  
**Submission:** Libp2p2035: Resilient Networking Research Track · Devcon 8 Mumbai 2026  
**Repo:** https://github.com/Nkovaturient/agentrust-libp2p  
**Status:** Draft — nineteen local measured scenarios (01–15, 17–19, 21), two threshold samples (23, 25), one challenge-adjudication sample (24), one staked-reviewer sample (26), one escalated-review sample (27), one appeal-window sample (28), one registry-draw sample (30), and three Base Sepolia samples (22, 29, 31), one public-path revocation delay, one loopback dropper, and the Docker testnet (01–05) are in the repo. §6.15 is opt-in issuance work with a short-lived challenge, not economic Sybil resistance. §6.16 is one public-path delay sample, not a loss rate. §6.17 is one loopback peer that received a revocation and did not relay it. §6.18 measures the same SHA-256 search at 18 bits on one CPU, still a bigger smoke test and not stake. §6.19 is a stake gate measured against an in-process lock registry. §6.20 is one measured sample of the same gate against a real EVM lock contract on anvil, in a private test chain. §6.21 binds a slash to a double-issue evidence hash a verifier recomputes offline. §6.23 puts the slash behind a 2-of-3 proposer threshold and a dispute window. §6.24 and §6.25 add a bonded challenge and a review verdict, first with one proposer and one reviewer and then with 2-of-3 disjoint sets on each side. §6.26 makes the review vote carry a bond, so the side that loses the verdict pays. §6.27 escalates a split verdict to a larger, disjoint reviewer set so a captured 2-of-3 cannot settle alone. §6.28 holds an upheld verdict for an appeal window that reopens the round. §6.22 is one public-network sample on Base Sepolia, with a single arbiter that is also the deployer. §6.29 measures the §6.27–§6.28 contract on Base Sepolia; one deployer funded every actor key there, so it is a sample of threshold mechanics, not of independent operators. Ed25519-chain ZK remains unmeasured.  

<img width="2172" height="724" alt="ChatGPT Image Oct 27, 2026, 04_49_40 PM" src="https://github.com/user-attachments/assets/01fb231c-4ee2-4aeb-8d8d-57cf4a8550d9" />


---

## Abstract

As peer-to-peer networks evolve to host autonomous agents rather than passive data-sharing nodes, the question of inter-node trust becomes critical: 

> how does a node know that another node is genuinely authorised to perform an action, without consulting a central authority? 

Existing libp2p infrastructure provides strong *identity* (via Ed25519 PeerIDs and the Noise protocol) but no native mechanism for *authorisation*. 

- I present **AgentTrust**, a lightweight trust layer for libp2p that introduces signed capability tokens, transitive delegation chains, gossip-propagated revocation, and cryptographic Sybil resistance — all built exclusively on primitives already present in the js-libp2p stack. 

  - We describe the protocol design, implement a proof-of-concept in JavaScript on Node.js, and evaluate it across nineteen local experiment scenarios on a five-node mesh (Docker Compose still runs the original five), plus one public-path revocation delay (§6.16). 
  - In my measurements, delegation chains of depth 1 to 8 verify at roughly 0.05 ms per token while the verifier holds no connection to the issuer, and depth 9 is rejected; revocations reach a verifier in a few milliseconds on a single host; and the three forgery, chain-theft, and non-delegatable-extension attempts we ran were all rejected. 
  - The experiments also exposed a missing parent-link check in chain verification, which is now fixed. 
  - We identify economic Sybil resistance, gossiped reputation, libp2p Peer ID rotation, and zero-knowledge proofs of Ed25519 delegation chains as open problems aligned with libp2p’s own security guidance (authorization and Sybil mitigations live above the transport layer [libp2pSec]). 
  
- Track 4 scope for this submission: **capabilities, delegated chains, verifiable authorization, gossip revocation, and cryptographic forgery resistance** — not a full eight-pillar trust stack in one PoC.


## 1. Introduction

Modern libp2p deployments — from IPFS to Ethereum's consensus layer — authenticate peers via their PeerID, a self-certifying identifier derived from an Ed25519 public key. This gives each node a stable, unforgeable identity. However, identity is not the same as authorisation. A peer knowing *who* another peer is tells it nothing about *what* that peer is permitted to do.

This gap becomes acute when nodes are autonomous agents rather than human-operated clients. Consider a mesh of AI inference nodes where node A has been granted the right to execute workloads, and wishes to delegate a subset of that right to node B for a bounded period. There is no standard libp2p mechanism for A to convey this grant, for B to prove it to a third node C, or for the original granter to revoke it if node B is later compromised.

Prior work on decentralised authorisation (UCAN [UCAN2023], capability-based security [Miller2003], object-capability models [Hardy1988]) provides theoretical foundations, but these have not been integrated with the libp2p stack in a form that is lightweight, revocable, and compatible with GossipSub-based dissemination.

**This paper contributes:**
1. A protocol specification for capability tokens natively compatible with libp2p PeerIDs and Ed25519 keypairs (§3).
2. A delegation chain format that allows any node to verify a transitive grant without contacting the original issuer (§3).
3. A GossipSub-based revocation mechanism with measured propagation characteristics (§4, §6).
4. A proof-of-concept implementation in JavaScript on Node.js with a five-node Docker Compose testnet (§5).
5. Fifteen local experiment scenarios (§6). Docker still runs the original five.
6. An honest account of what is not proved: the measured hiding proof (§6.13) does not cover a libp2p Ed25519 chain (§7).


## 2. Related Work

i. **Capability-based security** was formalised by Miller et al. [Miller2003] and operationalised in systems such as the E language and later object-capability models for distributed systems. UCAN (User-Controlled Authorisation Networks) [UCAN2023] applies capability tokens to decentralised identity contexts, particularly in the IPFS/Filecoin ecosystem. my work is directly inspired by UCAN's token format but adapts it to libp2p PeerIDs and integrates revocation via GossipSub rather than through a separate channel.

ii. **libp2p identity and security.** The Noise protocol framework [Perrin2018], as implemented in libp2p, provides authenticated key exchange and encrypted streams. Every libp2p node already possesses an Ed25519 keypair from which its PeerID is derived. AgentTrust reuses these keys for capability signing, adding no new key management burden. Official libp2p documentation stresses that Peer ID authentication is distinct from authorization: applications must define who may do what [libp2pSec] — the gap AgentTrust targets.

iii. **GossipSub** [Vyzovitis2020] is libp2p's publish-subscribe protocol, used in Ethereum 2.0 for beacon block propagation. GossipSub v1.1 introduced peer scoring and spam resistance. We use GossipSub as the revocation dissemination channel — a natural fit given that revocations are small, broadcast-oriented events that benefit from the same mesh topology.

iv. **Agentic P2P networks.** Wang et al. [Wang2025] identify capability sharing as a central primitive for next-generation agentic P2P systems, distinguishing content distribution (what libp2p does today) from capability and action sharing (what agentic systems need). AgentTrust is a concrete step toward the trust layer their work identifies as a gap.

v. **Inter-agent trust models.** Hu et al. [Hu2025] propose a taxonomy of inter-agent trust mechanisms including brief, claim, proof, stake, reputation, and constraint. AgentTrust implements the *proof* and *claim* layers (cryptographic capability chains) and lays groundwork for *reputation* (§7).

vi. **Prior work by the author.** This project builds directly on the author's prior open-source libp2p contributions: LLMesh [LLMesh] (GossipSub-based P2P mesh with embedded LLM nodes), Rachax402 [Rachax402] (agent discovery via ERC-8004 and x402 payment-gated execution), and Lattice [Lattice] (private solver mesh with intent routing). These demonstrate practical familiarity with js-libp2p and are cited as engineering prior art rather than academic novelty.


## 3. Protocol Design

### 3.1 Capability Token

A Capability Token is a JSON object signed with the issuer's Ed25519 private key (the same key underlying their libp2p PeerID). Its fields are:

```
version       — protocol version ("agentrust/0.1")
tokenId       — UUID v4, globally unique
issuer        — PeerID of the signing node
subject       — PeerID of the peer receiving the capability
action        — scoped action label (e.g., "relay:forward", "compute:execute")
scope         — optional resource/context constraint
issuedAt      — ISO 8601 timestamp
expiresAt     — ISO 8601 expiry timestamp (or null for no expiry)
delegatable   — boolean: may the subject re-delegate this capability?
parentTokenId — tokenId of the parent (null for root tokens)
signature     — base64url Ed25519 signature over canonical JSON payload
```

The signature is computed over all fields except `signature` itself, with keys sorted lexicographically to ensure canonical form. Verification uses the issuer's public key. For Ed25519, that key is embedded in the Peer ID: `publicKeyFromPeerId` calls `peerIdFromString(issuer).publicKey` (`Ed25519PeerId.publicKey`, identity multihash `0x00`). `registerPeer` does not override that key. Which Peer ID is allowed to be a root issuer is not decided by this lookup. Verifiers may opt in with `setTrustedRootIssuers` (scenario 07 / §6.7); the default remains unrestricted.

### 3.2 Delegation Chain

A Delegation Chain is an ordered array of capability tokens, root first:

```
[ rootToken(issuer=A, subject=B),
  delegatedToken(issuer=B, subject=C, parentTokenId=rootToken.tokenId) ]
```

Chain validity requires:
- Root token has `parentTokenId: null`
- Each token's `issuer` equals the previous token's `subject`, and its `parentTokenId` equals the previous token's `tokenId`
- All non-terminal tokens have `delegatable: true`
- Maximum chain depth: 8 (bounds verification cost)
- All tokens pass individual signature, expiry, and revocation checks

Any node holding the public keys of all issuers in the chain can verify it independently, without network contact to any issuer. This is the core property enabling trustless authorisation in a decentralised mesh.

### 3.3 Revocation

The issuer of a token may revoke it by publishing a signed `RevocationEvent` on the GossipSub topic `/agentrust/1.0.0/revocations`. The event carries the `tokenId`, the revoker's PeerID, a timestamp, and an Ed25519 signature.

Each node keeps one Revocation Registry. Scenarios 01–05 use the in-memory map. If `revocationStorePath` is set, `record` appends the signed event to a JSONL file and a new process loads it. On receiving a valid revocation event, the node records the `tokenId`. All subsequent chain verifications check the registry first. Cascade revocation is implicit: revoking a root token invalidates all descendant tokens because chain verification walks upward through `parentTokenId`.

After a partition, GossipSub's message cache is not the heal. `syncRevocations` republishes stored events on `/agentrust/1.0.0/revocations` once the mesh is non-empty, and the receiver checks the signature before recording. A loopback Jest test covers a split, an issuer restart from the file, and heal. That test is not a §6 result and states no WAN latency.

**Revocation window.** Between the moment of revocation and full GossipSub propagation, a revoked token may still be accepted by nodes that have not yet received the event. This window is bounded by GossipSub's expected O(log N) propagation rounds (§6.2) but is a real security consideration documented in the threat model.

### 3.4 Sybil Resistance (Cryptographic)

An attacker generating a new Ed25519 keypair (and thus a new PeerID) cannot forge a token signed by a different key. Signature verification rejects any token whose `issuer` PeerID does not match the key that produced the signature. This provides **cryptographic Sybil resistance** — forgery is computationally infeasible under standard Ed25519 security assumptions.

*Economic Sybil resistance* — preventing an attacker from acquiring a large number of legitimately issued capabilities — is not addressed by this prototype and is a noted limitation (§7).

---

## 4. Architecture

```
                 ┌─────────────────────────────────────┐
                 │         TrustManager (per node)      │
                 │                                       │
                 │  issue()     verify()    revoke()     │
                 │     │            │           │        │
                 │  CapabilityMgr  ChainVerify  RevocReg │
                 └───────────────────┬─────────────────┘
                                     │
              ┌──────────────────────▼──────────────────────┐
              │           js-libp2p Services                  │
              │  Noise (auth+encrypt)  │  GossipSub (revoke) │
              │  WebSockets (transport)│  PeerID (identity)  │
              └──────────────────────────────────────────────┘
```

Each libp2p node instantiates a single `TrustManager`, which wraps:
- **Capability issuance** (`capability.js`): signs new tokens with the node's Ed25519 key
- **Delegation chain verification** (`delegation.js`): walks the chain, checks each token
- **Revocation registry** (`revocation.js`): one store, in memory unless a JSONL path is set; GossipSub subscription plus republish on heal
- **Issuer keys**: Ed25519 public key read from the Peer ID. A cache remains only for Peer IDs that do not embed a key

---

## 5. Implementation

### 5.1 Technology Stack

| Component | Choice | Rationale |
|---|---|---|
| Language | JavaScript (Node.js ESM) | Matches current repo; TypeScript optional later |
| P2P layer | js-libp2p 2.x (`libp2p` ^2) | Native WebSockets, Noise, GossipSub |
| Encryption | Noise (`@chainsafe/libp2p-noise`) | libp2p standard; reuses PeerID keypairs |
| Pubsub | GossipSub (`@chainsafe/libp2p-gossipsub`) | Already present in libp2p stack |
| Signing | Ed25519 via `@libp2p/crypto` | Reuses PeerID keypairs; no new key infra |
| Testnet | Docker Compose | 5 containers, reproducible for reviewers |

### 5.2 Proof-of-Concept Status

> **Honest disclosure:** The following table reflects the state of the implementation at time of submission.

| Component | Status | Notes |
|---|---|---|
| Protocol spec | ✅ Complete | `docs/PROTOCOL_SPEC.md` |
| `capability.js` | ✅ Complete | Issue, sign, verify single token |
| `delegation.js` | ✅ Complete | Chain build, verify, summarise |
| `revocation.js` | ✅ Complete | Registry, optional JSONL log, GossipSub broadcast/subscribe, republish on heal |
| `TrustManager.js` | ✅ Complete | Unified facade |
| `createNode.js` | ✅ Complete | libp2p node factory |
| Experiment runner | ✅ Complete | Local scenarios 01–15, 17, and 18; Docker 01–05 |
| Docker Compose testnet | ✅ Complete | `docker compose up` builds the image, forms the mesh, runs 5/5 scenarios (01–05), writes results to the host |
| Unit tests | ✅ Complete | 66 tests |
| ZK hiding proof | ✅ Measured §6.13 | o1js; two Pasta-curve signatures; not an Ed25519 Peer ID chain |

### 5.3 Repository

```
https://github.com/Nkovaturient/agentrust-libp2p
```

Reviewers can reproduce all experiments with:

```bash
git clone https://github.com/Nkovaturient/agentrust-libp2p
cd agentrust-libp2p
docker compose -f docker/docker-compose.yml up --build --abort-on-container-exit --exit-code-from runner
# Results written to ./results/experiment-run-<timestamp>.json
```

Or run locally (Node.js 22 or newer, no Docker):

```bash
npm install
npm test
npm run experiment          # one run
npm run experiment:bench    # 5 runs, writes results/bench-summary.json
```

---

## 6. Experiments and Evaluation

> **Note:** Every number in this section is **[MEASURED]** and comes from a committed results file: `results/experiment-run-canonical.json` (scenarios 01–05: local mesh, run `2026-10-29T20-27-16-041Z`, Node v24.10.0; scenario 06 appended from `2026-12-04T20-14-33-766Z`; scenario 07 appended from `2026-12-07T18-35-51-826Z`; scenario 08 appended from `2026-12-08T18-09-21-447Z`; scenario 09 appended from `2026-12-09T18-21-30-532Z`; scenario 10 appended from `2026-12-09T18-34-15-213Z`; scenario 11 appended from `2026-12-11T15-40-49-295Z`; scenario 12 appended from `2026-12-11T17-20-12-840Z`; scenario 13 appended from `2026-12-11T17-31-25-619Z`; scenario 14 appended from `2026-12-11T18-35-27-361Z`; scenario 15 appended from `2026-12-20T17-05-53-790Z`; scenario 16 appended from `2026-12-21T17-37-40-710Z`; scenario 17 appended from `2026-12-21T18-18-54-860Z`; scenario 18 appended from `2026-12-22T16-11-00-182Z`; scenario 19 appended from `2026-12-22T17-36-20-318Z`; scenario 20 appended by `npm run experiment:stake` on `2026-12-22T17:53:04Z` (anvil, chainId 31337); scenario 21 appended from a `2026-12-22T18-1` run; scenario 23 appended by `npm run experiment:stake` on `2026-12-22T18:53:00Z` (anvil), same Node; scenario 29 appended by `npm run experiment:stake:public:multisig` on `2026-12-24T17:41:50Z` (Base Sepolia, chainId 84532); scenario 30 appended by `npm run experiment:stake` on `2026-12-26T11:39:35Z` (anvil); scenario 31 appended by `npm run experiment:stake:public:multisig` on `2026-12-26T16:23:52Z` (Base Sepolia, chainId 84532), `results/bench-summary.json` (median, with min–max, over 5 consecutive local runs; raw files in `results/bench/`), and `results/experiment-run-canonical-docker.json` (Docker testnet, run `2026-10-26T14-20-08-270Z`, Node v22.23.4; scenarios 01–05 only). Statements that no run backs are labelled **[NOT MEASURED]**.

**Method.** Five agents (bootstrap, issuer, delegatee, verifier, attacker) connect to the bootstrap node in a star topology. A scenario starts only after the revocation topic mesh has formed (the bootstrap node sees four connected peers, four subscribers and four mesh peers). In *local* mode the five libp2p nodes run in one OS process on 127.0.0.1. In *Docker* mode they run in five containers on one bridge network, and the runner drives them through an HTTP control API used only for orchestration; tokens and revocations still travel as signed tokens and GossipSub messages. Times come from `performance.now()`.

### 6.1 Scenario 01 — Delegation Chain Depth

**Setup:** The issuer creates chains of depth 1 to 9 (a chain of depth *d* has *d* tokens, issuer → delegatee → hop agents → verifier). The verifier checks each chain five times and we record the median.

**Success criterion:** Depths 1–8 return VALID with the verifier as chain tail, depth 9 is rejected, and the verifier holds no connection to the issuer before or after the sweep.

**Result [MEASURED]:** All criteria held. The verifier was connected to the issuer neither before nor after the sweep (`verifierConnectedToIssuer: false` in both samples). Depth 9 was rejected with `Chain depth 9 exceeds maximum 8`.

| Depth | Outcome | Verify time, canonical run (ms) | Verify time, median of 5 runs (min–max, ms) |
|---|---|---|---|
| 1 | valid | 0.076 | 0.081 (0.058–0.084) |
| 2 | valid | 0.128 | 0.135 (0.105–0.158) |
| 3 | valid | 0.172 | 0.179 (0.142–0.193) |
| 4 | valid | 0.234 | 0.236 (0.187–0.242) |
| 5 | valid | 0.265 | 0.279 (0.238–0.296) |
| 6 | valid | 0.332 | 0.323 (0.276–0.330) |
| 7 | valid | 0.379 | 0.376 (0.340–0.380) |
| 8 | valid | 0.402 | 0.416 (0.375–0.431) |
| 9 | rejected | 0.005 | 0.004 (0.003–0.005) |

Verification time grows linearly with depth, at roughly 0.05 ms per added token, which matches one Ed25519 signature check per token. Depth 9 is rejected on the length check alone, before any signature work.

In Docker mode all depths 1–8 also verify and depth 9 is rejected, but each call includes an HTTP round trip to the verifier container: 0.58 ms at depth 1, 0.82 ms at depth 8, and 0.39 ms at depth 9 (no signature work). The HTTP overhead dominates, so the local numbers are the ones to use for verification cost.

**Baseline comparison [NOT MEASURED]:** We did not implement an issuer-contact baseline. Analytically, a verifier that asks the issuer on every check pays at least one network round trip per verification, whereas chain verification pays only signature operations.

### 6.2 Scenario 02 — Revocation Propagation Timing

**Setup:** The issuer creates a token for the delegatee, the verifier accepts it, the issuer revokes it over GossipSub, and the verifier is polled every 2 ms until its registry contains the revocation. The clock starts when `revoke()` is called. Each run repeats this three times with a fresh token.

**Variables:** 5 nodes, GossipSub defaults, no injected network delay, single host.

**Result [MEASURED]:** In every round the verifier accepted the chain before revocation and rejected it afterwards with `Token at index 0: Token <id> has been revoked`.

| Setting | Propagation time (ms) |
|---|---|
| Local, canonical run (3 rounds) | median 2.03 (min 2.00, max 2.30) |
| Local, 5 runs | median of run medians 2.33 (min 2.21, max 2.40) |
| Docker, canonical run (3 rounds) | median 4.86 (min 4.55, max 5.00) |

The Docker figure includes two HTTP calls from the runner (the revoke request and each registry poll), so it overstates the pure gossip delay. The 2 ms polling interval limits resolution: these figures show that propagation takes a few milliseconds on a single host, not a precise latency.

**Honest limitation:** All nodes share one host. In local mode they also share one process, so messages cross only loopback sockets. Propagation over geographically distributed nodes with realistic delay, loss, or partitions is **[NOT MEASURED]** and is future work.

### 6.3 Scenario 03 — Sybil / Forgery Probe

**Setup:** An attacker node makes one attempt per variant while a legitimate non-delegatable chain exists:
- **A: Forgery** — signs a token with its own key but claims the issuer's PeerID.
- **B: Chain theft** — presents the delegatee's legitimate chain, claiming to be the attacker.
- **C: Non-delegatable extension** — asks the delegatee to delegate from a `delegatable: false` token.

**Success criterion:** All three attempts are rejected for the expected reason and the legitimate chain still verifies afterwards.

**Result [MEASURED]:** All three attempts were rejected, and the legitimate control chain verified as valid.
- Attack A: the explicit forgery probe reported `Signature mismatch — key does not match claimed issuer`, and chain verification returned `Invalid signature on token <id>`.
- Attack B: verification returned `Chain subject mismatch: expected <attacker>, got <delegatee>`.
- Attack C: `delegate()` threw `Token <id> is not delegatable` before producing any token.

This is one attempt per variant, so it demonstrates that these specific attacks fail, not a rejection rate.

### 6.4 Scenarios 04 and 05 — Chain Integrity and Concurrent Revocation

**04 — Chain integrity.** A legitimate 5-token chain is verified (valid, every `issuer` equals the previous `subject`, every `parentTokenId` equals the previous `tokenId`). Four malformed chains are then verified, each carrying valid signatures except where the signature is the point of the test.

| Malformed chain | Outcome [MEASURED] |
|---|---|
| Token issued by a party that is not the previous subject | rejected: `Chain break at index 1: expected issuer <peer>, got <peer>` |
| Token whose `parentTokenId` points at an unrelated token | rejected: `Chain break at index 1: expected parentTokenId <id>, got <id>` |
| Extension of a non-delegatable token | rejected: `Token at index 0 is not delegatable but chain continues` |
| Valid token whose `action` was changed after signing | rejected: `Token at index 1: Invalid signature on token <id>` |

**Finding.** The first version of this scenario showed that chain verification accepted a validly signed token whose `parentTokenId` pointed at an unrelated token, because only issuer and subject linkage were checked. A delegatee could therefore splice a token from a different chain. Chain verification now also requires each token's `parentTokenId` to equal the previous token's `tokenId`, and `packages/trust/test/delegation.test.js` covers this case. All results above are from after the fix.

**05 — Concurrent revocation.** Two tokens with different actions are accepted by the verifier, then revoked concurrently by the issuer. Each revocation must reach the verifier's registry independently, after which both tokens are rejected with a `revoked` reason. Time is measured from the start of the concurrent `revoke()` calls.

| Setting | Per-token time (ms) | Time until both are revoked (ms) |
|---|---|---|
| Local, canonical run | 1.77 and 1.78 | 1.78 |
| Local, 5 runs | — | median 1.90 (min 1.59, max 3.08) |
| Docker, canonical run | 3.62 and 3.72 | 3.72 |

The canonical local run (1.78 ms) sits inside the five-run range (1.59–3.08 ms) and near the median (1.90 ms). The spread is still large at this timescale, so no single run should be read as a stable latency.

### 6.5 Threats to Validity

- Scenarios 01–05 in this section are one host, loopback or one Docker bridge. Scenario 16 is a separate one-sample public path. Loss and partitions are not measured.
- Small samples: three rounds per run for scenario 02, five repetitions per depth, five runs for the median, twenty nonce searches for scenario 18. Nonce search time is a geometric draw, so scenario 18's min and max differ by two orders of magnitude.
- Local runs use Node v24.10.0 and the Docker run uses Node v22.23.4.
- Revocation timings have a 2 ms polling resolution, and Docker timings include HTTP orchestration overhead.
- Scenarios 04 and 05 run in the same mesh as the earlier scenarios and use fresh token identifiers rather than a fresh mesh per scenario.

### 6.6 Scenario 06 — Issuance Flood (Issuer-Local Rate Limit)

**Setup:** After scenarios 01–05, the local runner enables `AGENTRUST_ISSUE_LIMIT=10` and `AGENTRUST_ISSUE_WINDOW_MS=60000` on the issuer process. The issuer issues to ten fresh ephemeral PeerID subjects, then attempts an eleventh. The limit is off by default so earlier scenarios stay unlimited. Docker does not run this scenario in the current harness (the issuer container cannot toggle the env mid-suite over HTTP).

**Success criterion:** `accepted === 10`, `rejected === 1`, and `rejectedReason` is exactly `issuance limit exceeded`. The rejected `issue()` throws before a token is signed. The scenario reason states that the counter lives in the issuer process and a restart clears it.

**Result [MEASURED]:** All criteria held (`limit: 10`, `accepted: 10`, `rejected: 1`, `rejectedReason: "issuance limit exceeded"` in `results/experiment-run-canonical.json`, source run `2026-12-04T20-14-33-766Z`).

**Honest reading.** This is a negative test of an in-process issuance policy. It is not economic Sybil resistance: there is no stake, proof-of-work, or web of trust, and a restarted issuer starts with an empty counter.

### 6.7 Scenario 07 — Root-Issuer Allowlist

**Setup:** The verifier enables an opt-in allowlist containing only the mesh issuer Peer ID (`setTrustedRootIssuers`). The issuer creates a root chain for the delegatee (expect accept). A fresh ephemeral Peer ID then issues a separately signed root to the same subject (expect reject). The allowlist is cleared afterward so later runs stay unlimited. Default is off: scenarios 01–06 do not set it. Docker does not run this scenario in the current harness.

**Success criterion:** The allowlisted root verifies; the stranger root is rejected with reason exactly `untrusted root issuer` after its signature has already verified.

**Result [MEASURED]:** All criteria held (`allowedAccepted: true`, `untrustedRejected: true`, `rejectedReason: "untrusted root issuer"` in `results/experiment-run-canonical.json`, source run `2026-12-07T18-35-51-826Z`).

**Honest reading.** Resolving an Ed25519 public key from a Peer ID is not the same as authorizing that Peer ID as a root. The allowlist is verifier-local policy, not a DHT or directory.

### 6.8 Scenario 08 — Transitive Issuance

**Setup:** The mesh issuer is the trusted root and mints a chain for the delegatee with no prior proof. The attacker enables `setTransitiveIssuance([issuer])` and is not itself a listed root. It then tries three `issue()` calls: a fresh PeerID with no chain, the delegatee presenting the root chain (`priorChain`), and a fresh PeerID presenting a chain that PeerID signed for itself. The policy is cleared afterward. Default is off, so scenarios 01–07 do not set it. Docker does not run this scenario.

**Success criterion:** The root mint returns a token. The stranger and the self-signed chain throw `subject lacks trusted capability` before a token is signed. The delegatee with the root chain receives a token whose subject is the delegatee.

**Result [MEASURED]:** All criteria held (`rootBootstrapAccepted: true`, `strangerRejected: true`, `provenSubjectAccepted: true`, `selfSignedRejected: true`, `rejectedReason: "subject lacks trusted capability"` in `results/experiment-run-canonical.json`, source run `2026-12-08T18-09-21-447Z`).

**Honest reading.** This stops a cooperative non-root from onboarding strangers. A listed root can still mint to any Peer ID. There is no stake and no proof-of-work.

### 6.9 Scenario 09 — Chain Disclosure

**Setup:** The verifier is handed a full chain of depth 1 (issuer → verifier) and depth 8 (issuer → delegatee → six hop Peer IDs → verifier). `peerIdsDisclosedByChain` counts distinct `issuer` and `subject` Peer IDs on that chain. Each chain is also verified.

**Success criterion:** Both chains verify. Depth 1 discloses 2 Peer IDs. Depth 8 discloses 9. That is depth plus one when the parties are distinct.

**Result [MEASURED]:** All criteria held (`samples` in `results/experiment-run-canonical.json`: depth 1 discloses 2, depth 8 discloses 9, both `valid: true`, source run `2026-12-09T18-21-30-532Z`).

**Honest reading.** This counts what verification already receives. It is not a zero-knowledge proof and it does not hide intermediate Peer IDs.

### 6.10 Scenario 10 — Identity Continuity

**Setup:** The issuer grants a delegatable token to the delegatee. The delegatee then creates a new Ed25519 Peer ID. That new Peer ID tries to delegate the token. It also tries again with a `peer-rotation` signed by the old subject key. The verifier checks the extended chain with no rotation, with the real rotation, and with a rotation signed by the attacker. The old token is checked on its own.

**Success criterion:** The old token still verifies. Delegation by the new Peer ID throws `Delegator must be the subject of the parent token` when no rotation is supplied. The extended chain fails verification until the old subject's rotation is presented, and then it verifies. The attacker's signature does not make that chain valid.

**Result [MEASURED]:** All criteria held (`priorTokenStillValid`, `delegateWithoutRotationRejected`, `unprovenSuccessorRejected`, `successorChainValid`, and `forgedRotationRejected` are true in `results/experiment-run-canonical.json`, source run `2026-12-09T18-34-15-213Z`).

**Honest reading.** The old token stays valid because its issuer Peer ID still embeds the key that signed it. The rotation is one presented link from the old subject to the new Peer ID. It does not change the node's libp2p Peer ID, and it is not gossiped.

### 6.11 Scenario 11 — Capability Score

**Setup:** The issuer grants the delegatee one token. The verifier calls `observe` with that chain twice. The attacker then presents the same chain as if it were their own. `verify` is unchanged: the score is not an input to acceptance.

**Success criterion:** The first observation returns 1. The repeat returns 1. The attacker's observation throws `unproven capability` and their score stays 0.

**Result [MEASURED]:** All criteria held (`provenScore: 1`, `repeatScore: 1`, `strangerScore: 0`, `rejectedReason: "unproven capability"` in `results/experiment-run-canonical.json`, source run `2026-12-11T15-40-49-295Z`).

**Honest reading.** The score counts distinct verified token ids in this process. It is not published on `/agentrust/1.0.0/trust-gossip`, it does not affect `verify`, and a peer who can obtain a real token can still score themselves.

### 6.12 Scenario 12 — Redacted Chain

**Setup:** The issuer grants a delegatable token to the delegatee, who delegates it to the verifier. The verifier checks three presentations: the full chain, the same chain with the intermediate Peer ID replaced by `hidden`, and the tail token alone.

**Success criterion:** The full chain verifies. The redacted chain is rejected with `Invalid signature`. The tail-only chain is rejected because its first token is not a root.

**Result [MEASURED]:** All criteria held (`fullValid: true`, `redactedRejected: true`, `tailOnlyRejected: true` in `results/experiment-run-canonical.json`, source run `2026-12-11T17-20-12-840Z`).

**Honest reading.** This shows that verification requires the signed Peer IDs. It is not a zero-knowledge proof, and no proof system was added.

### 6.13 Scenario 13 — Hidden Chain Proof

**Setup:** A two-signature chain is signed with o1js Pasta-curve keys: a root key signs a token to an intermediate key, and that key signs a token to the subject. The verifier receives an o1js proof whose public inputs are the root key, the subject key, the action, and two revocation slots. The intermediate key and both signatures are private inputs. The libp2p mesh is only present so the scenario runs with the other local scenarios. Its Ed25519 Peer IDs are not inputs to the proof.

**Success criterion:** The proof verifies for the listed root. The intermediate key is absent from the public inputs, and the root and subject keys are present. Proving fails with `revoked token` when the first token id is a public revocation slot. A proof under a different root fails the verifier's allowlist. A flipped proof byte is rejected.

**Result [MEASURED]:** All criteria held (`validAccepted: true`, `middleHidden: true`, `subjectDisclosed: true`, `rootDisclosed: true`, `revokedRejected: true`, `untrustedRootRejected: true`, `tamperedRejected: true` in `results/experiment-run-canonical.json`, source run `2026-12-11T17-31-25-619Z`).

**Honest reading.** This is a real o1js proof for one fixed chain shape. It does not prove a libp2p Ed25519 capability chain, it does not hide the root or the subject, and it does not cover a longer chain. The Ed25519 path in `verify` is unchanged and still requires every Peer ID (scenario 12).

### 6.14 Scenario 14 — Revocation Mesh Split

**Setup:** Three libp2p nodes listen on `127.0.0.1`. The verifier dials only the attacker. The issuer dials nobody. The issuer grants the verifier a token, then revokes it. One second later the verifier checks the token. The verifier then dials the issuer, and the issuer calls `syncRevocations`.

**Success criterion:** During the split the verifier has a revocation-mesh peer and that peer is not the issuer, and the token still verifies. After the issuer is in the verifier's mesh, the republish count is at least 1 and `verify` rejects the token as revoked.

**Result [MEASURED]:** All criteria held (`verifierHadMeshPeer: true`, `issuerInVerifierMesh: false`, `acceptedWhileEclipsed: true`, `published: 1`, `rejectedAfterSync: true` in `results/experiment-run-canonical.json`, source run `2026-12-11T18-35-27-361Z`).

**Honest reading.** This is one process on loopback. The attacker never received the revocation during the split, so this does not show a peer dropping a message it already has. It does not measure WAN delay or loss.

### 6.15 Scenario 15 — Issuance Work

**Setup:** With `AGENTRUST_ISSUE_WORK_BITS=8`, the issuer hands out a short-lived challenge. The subject finds a nonce whose SHA-256 of `issuerPeerId:subjectPeerId:action:challenge:nonce` has eight leading zero bits. The scenario rejects missing work, a nonce bound to another subject, an expired challenge, and a nonce bound to another issuer. A valid challenge and nonce produce a signed root. A verifier with the same policy rejects a root that has no work fields. `8` bits is a smoke-test constant.

**Success criterion:** Missing work throws `issuance work missing`. Wrong-subject, stale, and wrong-issuer work throw `issuance work invalid`. A valid pair is accepted by `verify`. A policy-off token fails `verify` under the work policy with `issuance work invalid`.

**Result [MEASURED]:** All criteria held (`missingRejected`, `wrongSubjectRejected`, `staleChallengeRejected`, `wrongIssuerRejected`, `validAccepted`, `verifierRejectedNoWork` all `true` in `results/experiment-run-canonical.json`, source run `2026-12-20T17-05-53-790Z`).

**Honest reading.** This is CPU cost before a root signs, gated by a live issuer challenge and bound to that issuer's Peer ID. It is not stake and not economic Sybil resistance. A well-resourced attacker can still grind after receiving a live challenge and inside its lifetime.

### 6.16 Scenario 16 — Public-path revocation delay

**Setup:** The issuer listens on a public IPv4 address. The verifier, on another host, dials that WebSocket multiaddr and waits until the issuer is in its revocation mesh. It records five ping round trips on `/agentrust/1.0.0/wan-sample`, asks the issuer to sign one token, then sends a revoke request. `propagationMs` is the verifier-local time from that send until the verifier's registry contains the token id. The revoke reply is `{ ok: true }` and does not carry the revocation event. The local runner does not include this scenario. Docker stays 01–05.

**Success criterion:** The token verifies before the revoke and is rejected as revoked after the registry updates. The dial address is a public IP.

**Result [MEASURED]:** One sample passed (`public: true`, `pathRttMs: 206.395`, `requestRttMs: 212.01`, `propagationMs: 212.035` in `results/experiment-run-canonical.json`, source run `2026-12-21T17-37-40-710Z`).

**Honest reading.** This is one pair and one sample. It is not a loss rate, an eclipse, or a delivery bound. A peer who received the revocation and dropped it is scenario 17, on loopback.

### 6.17 Scenario 17 — Received revocation not relayed

**Setup:** Three libp2p nodes listen on `127.0.0.1`. The issuer dials only the middle peer. The verifier dials only the middle peer. That middle peer's subscription records a valid revocation. Its GossipSub forward and IWANT reply are skipped, and it does not republish on connect. The issuer then revokes one token. The run waits until the middle registry contains it, then three more seconds.

**Success criterion:** The middle peer's registry contains the token. The verifier's only mesh peer is that middle peer, and the issuer is not in the verifier's mesh. At least one forward was suppressed. `verify` on the verifier still accepts the token.

**Result [MEASURED]:** All criteria held (`dropperReceived: true`, `verifierMeshIsDropper: true`, `issuerInVerifierMesh: false`, `suppressedForwards: 4`, `verifierStillAccepts: true` in `results/experiment-run-canonical.json`, source run `2026-12-21T18-18-54-860Z`).

**Honest reading.** This middle peer received the signed revocation and refused to relay it. Scenario 14's neighbor never had the event. This is one loopback trio, not a loss rate and not a WAN delay. An unmodified peer still forwards and republishes.

### 6.18 Scenario 18 — Issuance work cost at 18 bits

**Setup:** Scenario 15 keeps its 8-bit smoke test unchanged. This scenario sets `AGENTRUST_ISSUE_WORK_BITS=18` and `AGENTRUST_ISSUE_WORK_CHALLENGE_MS=30000` for one run only and restores both afterwards. For each of twenty trials it creates a fresh issuer challenge, searches for a nonce bound to that challenge with a deadline at `Date.now() + 30000`, and issues and verifies the root when a nonce is found. `findWorkNonce` gained an optional deadline for this scenario: when the deadline is omitted the search is unbounded, as before; when it passes, the search returns null every 1,024 attempts. An expired search is counted in the denominator of twenty and is excluded from the timing summary. Verification is still one recomputed SHA-256. Docker stays 01–05.

**Success criterion:** Every completed search produces a nonce that `verify` accepts, and the metrics record `workBits: 18`, `trials: 20`, `completed`, `expired`, and `findMs` (`samples`, `median`, `min`, `max` of completed searches only). A row without `expired` is not accepted.

**Result [MEASURED]:** 20 of 20 searches found an 18-bit nonce, each verified in one check, and 0 hit the 30 s challenge lifetime. `findMs` median 54.298 ms (min 1.532, max 379.014) in `results/experiment-run-canonical.json`, source run `2026-12-22T16-11-00-182Z`, Node v24.10.0. A repeat local run over the same 20-trial setup measured median 102.8 ms (min 1.073, max 514.367).

**Honest reading.** Eighteen bits is 1,024 times the scenario 15 target on paper, and that ratio is not the result: a nonce search is a geometric draw, so the median under one tenth of a second and the 379 ms maximum describe this CPU, not a difficulty wall. A machine with more hash rate finishes sooner, and a well-resourced attacker can still grind inside the 30 s challenge lifetime once a live challenge is handed out. This is CPU cost before a root signs. It is not economic Sybil resistance and not stake.

### 6.19 Scenario 19 — Stake-gated root issuance

**Setup:** A verifier calls `setStakeRequirement` with a policy built over a pinned snapshot of locks (`createStakePolicy` in `packages/trust/src/stake.js`). The snapshot is `{ sourceRef, capturedAtMs, locks }` and the verifier never dials a chain inside `verify`. This run uses the in-process `local` source, standing in for a lock contract; the rail decision and the contract shape are in `docs/SCENARIO-19-DESIGN.md`. The requirement is opt-in and applies only to roots the verifier did not allowlist.

**Success criterion:** Eight booleans in one run — policy off accepts an unstaked root; policy on rejects it with exactly `root stake missing`; a lock at exactly `minUnits` is accepted and a depth-2 chain verifies; the same root is rejected with `root stake expired` after the lock lapses; a token verified before the slash is rejected with `root stake slashed` after it, and the slashed root throws `stake lock not active` on the next `issue()`; a chain delegated before the slash is rejected after it; and a second staked root still issues and verifies.

**Result [MEASURED]:** All eight held (`policyOffAccepted`, `unstakedRejected`, `stakedAccepted`, `expiredRejected`, `slashedExistingRejected`, `slashedNewMintRejected`, `slashedDescendantRejected`, `otherStakedRootAccepted`, `minUnits: 100`, `snapshotSourceRef: "local"` in `results/experiment-run-canonical.json`, source run `2026-12-22T17-36-20-318Z`, Node v24.10.0).

**Honest reading.** The lock is an in-process registry, not a chain: this measures the verifier policy and the token-level consequence, not economic security. There is no arbiter, no slashing evidence format, and no dispute path, and the run cannot say what `minUnits` should be. Stake prices one identity; it does not bound the cost of many funded Peer IDs. The TOCTOU window is snapshot staleness (`maxAgeMs`), not chain finality, and a stale snapshot is refused rather than trusted.

### 6.20 Scenario 20 — One measured stake sample against a real lock contract

**Setup:** `contracts/src/StakeLock.sol` holds one ETH bond per `sha256(peerId)`: `lock(bytes32,uint64)` payable, `withdraw` after `lockUntil`, `slash(bytes32,uint256)` restricted to a single arbiter, `lockOf(bytes32)` view. `npm run experiment:stake` starts `anvil` on a private chain, deploys the contract with `forge create` using the node's unlocked accounts (no key material is stored in the repo), locks 0.001 ETH for a fresh Ed25519 Peer ID, pins a snapshot from `lockOf` over JSON-RPC (`packages/experiments/lib/evmStake.js`), runs the scenario 19 verifier policy on it, then slashes and re-pins. Not part of `npm run experiment`, which stays offline. Needs foundry on `PATH`.

**Success criterion:** the unstaked root is refused with `root stake missing`, accepted after the lock, refused with `root stake slashed` after the arbiter's slash, and the slashed root cannot sign. The row records `chainId`, `contract`, `blockNumber`, `blockHash`, and `bondWei`.

**Result [MEASURED]:** One passing sample (`chainId: 31337`, `blockNumber: 3`, `bondWei: 1000000000000000`, `unstakedRejected`, `stakedAccepted`, `slashedRejected`, `slashedMintBlocked` all `true` in `results/experiment-run-canonical.json`, measured `2026-12-22T17:53:04Z`, Node v24.10.0).

**Honest reading.** This is a private test chain with unlocked accounts, one bond, one arbiter address with no dispute process, and a slash that now carries an evidence hash the contract cannot judge. It shows the gate reads a real contract and re-reads it after a slash; it is not a cost, liveness, or finality claim, and no public network was dialled.

### 6.21 Scenario 21 — Slashing evidence

**Setup:** `packages/trust/src/stakeEvidence.js` defines the one misbehaviour this prototype can check offline: one issuer Peer ID signed two different valid root tokens for the same subject and action. The envelope carries `kind`, `issuerPeerId`, `subjectPeerId`, `action`, `tokenIds`, and `evidenceHash = sha256(canonicalJson(payload))` over a fixed canonical form (sorted keys, no whitespace). `verifySlashEvidence` re-checks the envelope's self-consistency, that the presented tokens are the ones it names, that the pair is not the same token twice, the signature of both tokens, and their revocation state. `contracts/src/StakeLock.sol` now requires a non-zero `evidenceHash` on `slash`, records a pending slash, and moves funds only on `settle` after a dispute window; `challenge` cancels a pending slash.

**Success criterion:** the double issue is accepted as two valid tokens; an independent recomputation produces the same `evidenceHash`; the pair verifies as evidence; a tampered envelope, the same token twice, and a revoked token are refused with `evidence hash mismatch`, `tokens are identical`, and `token revoked`; a bond slashed with that evidence makes the verifier reject the issuer (`root stake slashed`); and a slash carrying no evidence hash is refused with `root stake evidence missing`.

**Result [MEASURED]:** All eight held (`doubleIssueAccepted`, `hashRecomputedEqual`, `evidenceAccepted`, `tamperedRejected`, `identicalRejected`, `revokedRejected`, `slashedAfterEvidence`, `zeroHashRejected` all `true`; `disputeWindowExercised: false` in `results/experiment-run-canonical.json`).

**Honest reading.** This proves one narrow fact: a key signed twice. It is not proof of any off-chain breach, and the contract still cannot judge the evidence it binds. `challenge` cancels a pending slash but nothing adjudicates it; the dispute window is a delay, not a court. The window itself is a contract constant that this local scenario does not exercise.

### 6.22 Scenario 22 — Base Sepolia stake sample

**Setup:** `npm run experiment:stake:public` reads `BASE_SEPOLIA_RPC` (default `https://sepolia.base.org`; https required, a local RPC is marked a fork) and `STAKE_DEPLOYER_PK` from the environment or a gitignored `.env`. No key material is written, logged, or committed; the chain work runs in-process with viem so the key never reaches a process list. The script deploys `StakeLock` with `solc 0.8.39` / `evm_version cancun`, locks 0.001 ETH for a fresh Ed25519 Peer ID, waits the configured confirmations (default 2), pins a snapshot with `chainId`, `blockNumber`, `blockHash`, verifies the root, slashes with a double-issue evidence hash, waits, re-pins, and verifies again.

**Result [MEASURED]** on Base Sepolia, one sample: contract `0x4473141f58aabaf4b47c7a74cf1920321fb26cfb`, `chainId 84532`, two confirmations per transaction. Blocks `75221406` (deploy), `75221419` (lock), `75221434` (slash); gas `935992` / `68453` / `147666`; submit-to-receipt latency `782` / `820` / `920` ms. The verifier refused the unstaked root with `root stake missing`, accepted it after the 0.001 ETH bond, and refused it with `root stake slashed` after the arbiter proposed a slash carrying the double-issue evidence hash. Independent re-read over the public RPC: `eth_getCode` returns 3713 bytes at that address, all three receipts have status `0x1`, and `threshold()` / `disputeWindow()` read `1` / `86400`. The same path had been pre-flighted on an `anvil --fork-url` chain and the fork row was removed, so this row is the public network. This row predates the challenge-adjudication contract of §6.24: it was measured with a 1-of-1 proposer, no bonds, and no reviewer set. A fork re-run against the current contract passes with deploy/lock/slash gas `1612473` / `68556` / `172029`; no second public run was made.

**Honest reading.** One sample on a testnet with a centralised sequencer and two confirmations is not finality, not liveness, and not a cost curve. Fork results are not public-network results and are labelled as forks.

### 6.23 Scenario 23 — Arbiter threshold

**Setup:** `StakeLock` takes an arbiter set and a threshold at construction. `slash(peerIdHash, amount, evidenceHash)` both proposes and approves: the first arbiter call opens a pending slash (fail closed: the bond immediately reads as not live), each later call from a *distinct* arbiter on the same evidence adds one approval, a different evidence hash opens a fresh proposal and resets approvals, and `settle` requires `approvals >= threshold` **and** the elapsed dispute window. `challenge` clears the pending slash during the window. `npm run experiment:stake` deploys a 2-of-3 set on anvil and drives three checks.

**Success criterion:** a single approval cannot settle (`threshold not met`); a second distinct arbiter approval plus the elapsed window settles; and a challenge inside the window makes `settle` revert (`no pending slash`).

**Result [MEASURED]:** All three held (`thresholdRefusedEarlySettle`, `thresholdSettled`, `challengeCancelled` all `true`; `arbiters: 3`, `threshold: 2`, `approvalsBeforeSettle: 2`, `requiredApprovals: 2`, `disputeWindowSeconds: 86400` in `results/experiment-run-canonical.json`).

**Honest reading.** The proposer set is a constructor choice, so the guarantee is only as good as who deployed it. Proceeds go to one treasury address (`proposers[0]`), not a fair split. A challenge no longer cancels the slash by itself; it stops settlement and hands the round to the reviewer set (§6.24). A threshold raises the number of colluding keys, it does not remove the trust.

### 6.24 Scenario 24 — Challenge adjudication, 1-of-1

**Setup:** `StakeLock` now has a state machine (`IDLE → PENDING → CHALLENGED → SETTLED`, cancel returns to `IDLE`), a proposer bond and a challenge bond, and a reviewer set with its own threshold. The clause `slash` opens a slash when the bond is `IDLE` and merely adds approvals while it is `PENDING`; a different evidence hash while a round is live is refused. `challenge` posts the challenge bond and opens the review round; `review` records one vote per reviewer; `adjudicate` applies the verdict. This scenario deploys a 1-of-1 proposer and a 1-of-1 reviewer on **distinct keys**, with a `slashBond` and a `challengeBond` of 0.001 ETH.

**Success criterion:** the challenge moves the bond to `CHALLENGED`; a reviewer reject cancels it and forfeits the proposer's bond; the same evidence can be proposed again; a different evidence hash is refused while a round is live (`evidence mismatch`); a reviewer approve settles and forfeits the challenger's bond; and a lapsed review window cancels with both bonds returned.

**Result [MEASURED]:** All six held (`challengedState`, `rejectVerdictCancels`, `reProposalAllowed`, `secondEvidenceRefused`, `approveVerdictSettles`, `lapsedReviewCancels`, `reviewerIsDistinctKey: true` in `results/experiment-run-canonical.json`).

**Honest reading.** The verdict is a recomputation the reviewer performs off-chain over the same evidence envelope as §6.21; the contract only records who attested and when. A reviewer set can therefore rubber-stamp garbage for evidence kinds that are not checkable, and a colluding set can force lapses that cost only the proposer bond. Bonds price spam; they are not calibrated. The statement this run supports is narrow: a challenge is decided rather than being a free veto.

### 6.25 Scenario 25 — Multisig adjudication, 2-of-3 on both sides

**Setup:** The same contract with `proposers = [P1,P2,P3]`, `proposerThreshold = 2`, `reviewers = [R1,R2,R3]`, `reviewerThreshold = 2`, and the two sets disjoint. Bonds as in §6.24.

**Success criterion:** one proposer approval cannot settle (`threshold not met`); a second opens the round; one reviewer vote cannot decide (`review pending`); an address outside the reviewer set is refused (`not reviewer`); a proposer key is refused by `review` (sets disjoint); and two reviewer approvals settle the bond.

**Result [MEASURED]:** All five held (`oneProposerRefused`, `oneReviewerRefused`, `outsiderRefused`, `setsDisjoint`, `twoReviewersSettle` all `true` in `results/experiment-run-canonical.json`).

**Honest reading.** Two colluding keys are needed on each side, up from one. The sets are still chosen by whoever deploys and proceeds go to one treasury address. This raises the cost of capture; it does not make the arbiter neutral. Reviewer stake is measured separately in §6.26.

### 6.26 Scenario 26 — Staked reviewers

**Setup:** `review(...)` is payable and must carry `reviewerBond`; the bond is held per `(peerIdHash, reviewer)`. When `adjudicate` applies a verdict, the reviewers whose vote matches the verdict are refunded and the losing side's bond goes to the treasury. A lapsed round refunds every reviewer, so nobody is punished for a round that never decided. The deployment is 2-of-3 proposers, 2-of-3 reviewers, `slashBond` and `challengeBond` 0.001 ETH, `reviewerBond` 0.001 ETH.

**Success criterion:** a review without the bond is refused (`reviewer bond`); two approve votes carry the verdict; the reviewer who voted against the decided verdict loses its bond to the treasury; the winning reviewers are refunded; and the verdict settles.

**Result [MEASURED]:** All held (`bondRequired`, `stakedVerdictSettled`, `losingReviewerForfeited`, `winningReviewerMadeWhole`, `treasuryGainedLosingBond` all `true` in `results/experiment-run-canonical.json`).

**Reentrancy.** The first version of this settlement paid a reviewer before zeroing that reviewer's stake, and in the rejected branch it paid while the bond still read `CHALLENGED`. A reviewer contract could reenter `adjudicate` from `receive()` and be paid again from pooled ETH belonging to other bonds. The fix is checks-effects-interactions throughout: `_planReviewerPayouts` zeroes every stake it reads and returns who is owed what, the state machine is closed to `SETTLED` or `IDLE` and the pending fields are cleared, and only then does any ETH leave the contract; `adjudicate`, `settle`, and `withdraw` also carry a `nonReentrant` guard as a second line. A reviewer whose `receive()` reverts cannot block a settlement: its share stays in the contract and `ReviewerPaymentSkipped` is emitted.

**Hostile payees and the balance invariant.** Three more cases are part of this row. (i) A reviewer whose `receive()` reverts must not block a settlement: its share is skipped, the event `ReviewerPaymentSkipped` is emitted, and the settlement completes (`receiveRevertDoesNotBlock: true`) with the skipped bond still in the contract (`skippedShareRetained: true`). (ii) A voter on the losing side of a decided round is never paid, so it has no callback at all (`loserHadNoCallback: true`); on a lapsed round its refund does fire, and from that `receive()` it tries both `adjudicate` and a `review` with the opposite vote — both refused (`lapsedReentryBlocked: true`, `attackerCalls: 1`). (iii) After every round of this scenario the script sums `accountedFor(hash)` — locked units, held proposer and challenge bonds, and reviewer stakes — over every bond in the deployment and compares it with `eth_getBalance` (`balanceConserved: true`). That sum covers rows 23–25's contracts as well, so the plain `settle()` path is inside the check. Two controls: the mutation that pays a reviewer before clearing state fails the row (`reentryBlocked=false, paidOnce=false`), and a mutation that pays a slashed amount without reducing `units` fails it too.

**Result [MEASURED]:** The hostile-reviewer test, the hostile payees, the late vote, and the balance invariant are all part of this row. `contracts/src/ReentrantReviewer.sol` votes on the winning (reject) side and calls `adjudicate` from its `receive()`. Measured: the fallback ran (`attackerCalls: 1`), the nested call failed (`reentrantReviewerBlocked: true`), the attacker was paid exactly one bond (`paidExactlyOnce: true`), an unrelated 0.05 ETH bond in the same contract was untouched (`victimBondIntact: true`), and a vote after the window was refused (`lateVoteRefused: true`). Re-running the same test against a deliberately mutated contract that pays before clearing state fails with `reentryBlocked=false, paidOnce=false`, so the test is not vacuous.

**Honest reading.** This is the first mechanism here in which a wrong vote costs the voter. It is still weak: a reviewer on the winning side of a captured round keeps its bond, so collusion that reaches quorum is profitable and unpunished, and a 1-of-1 reviewer can never be contradicted because there is no losing side. The bond is a flat amount, not calibrated to the value at stake, and it is returned on a lapsed round by design. `review` also refuses a vote after `reviewUnlock` (`lateVoteRefused`), so a round that lapses cannot be flipped by a late ballot: the lapse is final.

### 6.27 Scenario 27 — Escalated review

**Setup:** `StakeLock` takes a second reviewer set and its own threshold. When the first set reaches a verdict that is not unanimous (at least one approve and one reject) and a second set exists, `adjudicate` refunds the first-level bonds, resets the counters and moves the round to the second set (`state = ESCALATED`, `review2` votes, threshold 3-of-5). A unanimous first-level verdict settles directly. Deployment: 2-of-3 first set, disjoint 3-of-5 second set.

**Success criterion:** a split 2-of-3 verdict escalates rather than settling; two of five in the second set cannot decide (`review pending`); three of five settles; a unanimous first-level verdict does not escalate; and the balance invariant holds over both bonds.

**Result [MEASURED]:** All five held (`splitEscalated`, `secondSetQuorumRequired`, `escalatedSettles`, `unanimousNotEscalated`, `balanceConserved` all `true` in `results/experiment-run-canonical.json`).

**Honest reading.** In this row the second set is chosen at deployment, so a captured deployment captures both sets; §6.30 draws the second set from a live registry after the verdict instead. Escalation happens once, not recursively. A captured 3-of-5 still wins. What this buys is narrow and real: a 2-of-3 capture with one honest dissent no longer settles a slash by itself.

### 6.28 Scenario 28 — Appeal window

**Setup:** With `appealWindow > 0`, an upheld verdict moves the bond to `APPEALABLE` (`finalAt = now + appealWindow`) instead of settling. Anyone may `appeal` inside the window with `appealBond`, reopening the round in the second reviewer set; without an appeal, `finalize` pays out after `finalAt`. A rejected or lapsed appeal refunds the appellant; a failed appeal forfeits the appellant's bond. Deployment: 3600 s window, 0.002 ETH appeal bond, 3-of-5 second set.

**Success criterion:** the verdict is held and funds stay in the lock; `finalize` before the window reverts `appeal window open`; `appeal` without the bond reverts `appeal bond`; a bonded appeal reopens review; the reopened set rejects and cancels the slash; an unappealed verdict finalizes after the window; balance invariant holds.

**Result [MEASURED]:** All seven held (`verdictHeldInWindow`, `finalizeBeforeWindowRefused`, `appealRequiresBond`, `appealReopensReview`, `appealRejectionCancels`, `finalizeAfterWindow`, `balanceConserved` in `results/experiment-run-canonical.json`).

**Honest reading.** One appeal, not an iterated process. The window is a delay, not a court: it gives a second set one chance to look. A captured second set defeats it, and a griefer can burn the window with a bonded appeal that is forfeited only if the appeal fails.

### 6.29 Scenario 29 — Base Sepolia multisig sample

**Setup:** the §6.27–§6.28 contract deployed to Base Sepolia (`chainId 84532`) with 2-of-3 proposers, a 2-of-3 first reviewer set, a disjoint 3-of-5 second set, a 3600 s dispute window, a 1800 s review window, a 60 s appeal window, and bonds of 0.0001 / 0.0001 / 0.00005 / 0.0001 ETH (slash / challenge / reviewer / appeal). One funded deployer key contributes one proposer key, the challenger role, and the ETH float; nine further actor keys are generated in-process and funded 0.001 ETH each from that deployer so they can post bonds and pay gas.

**Success criterion:** the same transitions §6.27 and §6.28 measure on anvil must hold on a public testnet — a split 2-of-3 escalates, two of five cannot decide, three of five uphold, the upheld verdict is held for the window with an early `finalize` refused, a bare `appeal` is refused, a bonded appeal reopens and a 3-of-5 rejection cancels the slash, an unappealed verdict finalizes after the window, and `eth_getBalance` stays at or above `accountedFor` for both bonds.

**Result [MEASURED]** on Base Sepolia, one sample: contract `0xe6da95287a4c0209eaf339005b03f66046b62135`, head block `76061207`, two confirmations per transaction, measured `2026-12-24T17:41:50Z` on Node v24.10.0. All ten booleans are `true` in `results/experiment-run-canonical.json` (`splitEscalated`, `secondSetQuorumRequired`, `verdictHeldInWindow`, `finalizeBeforeWindowRefused`, `appealRequiresBond`, `appealReopensReview`, `appealRejectionCancels`, `secondRoundHeld`, `finalizeAfterWindow`, `balanceConserved`). Refusals came back with the contract's own reasons: `review pending`, `appeal window open`, `appeal bond`. Deploy latency 836 ms; the nine funding transactions took 20.4 s and the 25 settlement transactions 35.4 s in total.

**Honest reading.** This is a public-chain sample of the threshold mechanics, not of independent operators. The nine actor keys were generated by the same script that held the deployer key, so one operator still holds every key that voted: the row records `signersFundedByDeployer: 9` and `signerIndependence: "not claimed"`. What the bytecode does enforce is that one key cannot vote twice, cannot vote outside its set, and cannot reach any threshold alone, which is why the deployer's own key could not carry either level. The appeal window is 60 s rather than §6.28's 3600 s to keep the run short. As in §6.27, the second set is fixed at deployment, and escalation happens once.

### 6.30 Scenario 30 — Reviewer registry and a second set drawn after the verdict

**Setup:** `StakeLock` takes `drawSize` and `posthocThreshold` (both zero keeps §6.20–§6.29 behaviour). Anyone may `join()` the registry with their own bond; `leave()` returns it. When a split first-level verdict escalates, or an appeal reopens the round, `drawSize` members are drawn from the registry by a seeded Fisher–Yates over registry indices, with `seed = keccak256(abi.encode(peerIdHash, evidence, block.prevrandao, block.timestamp))`. The drawn set is recorded per peer ID hash and is cleared when the round ends. Deployment: 2-of-3 proposers, 2-of-3 first reviewer set, no static second set, `drawSize = 3`, `posthocThreshold = 2`; five members joined, each `join()` sent by that member.

**Success criterion:** the second set exists only after the dispute does — nothing is drawn before the verdict; the drawn members are distinct, are registry members, and a registry member who was not drawn is refused; the drawn quorum (2 of 3) is required to settle; a member can join and leave with the bond returned; and `balance == Σ accountedFor + Σ registryStake`.

**Result [MEASURED]** on anvil, contract `0x21df544947ba3e8b3c32561399e88b52dc8b2823`, measured `2026-12-26T11:39:35Z` on Node v24.10.0: all ten booleans `true` in `results/experiment-run-canonical.json` (`joinedBySelf`, `registryFilled`, `leaveRefundsBond`, `drawnAfterVerdict`, `drawnDistinct`, `drawnFromRegistry`, `outsiderRefused`, `drawnQuorumRequired`, `drawnSetSettles`, `balanceConserved`).

**Honest reading.** This is the first row here where the second set is not a deployment argument, so a captured deployment no longer pre-owns both sets. It is not signer independence either: membership is open and self-bonded, but an adversary who holds most registry bonds still dominates the draw, and the seed is block randomness — a party that controls both blocks around the draw can bias who is drawn. A drawn reviewer still posts `reviewerBond` per vote, a losing verdict forfeits it, and leaving the registry does not exit a dispute already drawn against that hash.

### 6.31 Scenario 31 — Registry draw on Base Sepolia

**Setup:** the §6.30 contract on Base Sepolia (`chainId 84532`) with `drawSize = 3`, `posthocThreshold = 2`, 2-of-3 proposers, a 2-of-3 first reviewer set, no static second set and a 3600 s dispute window. Ten actor keys were generated in-process and funded 0.0005 ETH each from the deployer key, which is also `proposers[0]`. Bonds: 0.0001 / 0.0001 / 0.00005 ETH (slash / challenge / reviewer).

**Success criterion:** the registry draw behaves on a public testnet as §6.30 measured on anvil — five members join with their own bond, one joins and leaves, nothing is drawn before the verdict, three distinct members are drawn after a split 2-of-3, a member who was not drawn is refused as `not reviewer`, one of three cannot decide (`review pending`), two of three settle, and the contract still holds the bond plus every registry stake.

**Result [MEASURED]** on Base Sepolia, one sample: contract `0x68ef20343c834bb9dd575339deb300ef6fa0f3d5`, head block `76901819`, two confirmations, measured `2026-12-26T16:23:52Z` on Node v24.10.0. All ten booleans are `true` in `results/experiment-run-canonical.json` (`joinedBySelf`, `registryFilled`, `drawnAfterVerdict`, `drawnDistinct`, `drawnFromRegistry`, `outsiderRefused`, `drawnQuorumRequired`, `drawnSetSettles`, `balanceConserved`), with registry stakes of 0.00025 ETH held by the contract. Deploy latency 776 ms; the ten funding transactions took 26.4 s and the settlement transactions 21.1 s in total.

**Honest reading.** Being on a public testnet changes nothing about the limits of §6.30: a registry majority still dominates the draw, the seed is block randomness, and the ten actor keys were generated and funded by one deployer — the row carries `signerIndependence: "not claimed"` again. What it adds is that the draw runs on a real chain, not only on a private one.

### 6.32 Scenario 32 — Referees that pay their own bond

**Setup:** an anvil deployment of the §6.30 registry contract (`drawSize = 3`, `posthocThreshold = 2`, 2-of-3 proposers, 2-of-3 first reviewer set, no static second set). The five referees are distinct accounts that join with their own bond paid from their own prefunded balance; the deployer sends no transfer to any of them, and no referee key is generated by the deployer.

**Success criterion:** the same draw path as §6.30, but with `deployerFundedReferees: 0` — each referee bonds itself, one joins and leaves, three are drawn after a split verdict, a non-drawn referee is refused as `not reviewer`, one of three is `review pending`, two of three settle, and the balance invariant holds.

**Result [MEASURED]** on anvil (row `32-independent-referees`): `deployerFundedReferees: 0`, `refereesSelfFunded: true`, `refereeRegistryFilled: true`, `refereeLeaveClean: true`, `refDrawnAfterVerdict: true`, `refDrawnFromReferees: true`, `refOutsiderRefused: true`, `refQuorumRequired: true`, `refSetSettles: true`, `balanceConserved: true`.

**Honest reading.** This is funding independence, not independent operators: every referee account still lives on one anvil node driven by one script, and the row's own `signerIndependence` field says the operator claim is not made. The operator-side path is `scripts/referee.mjs` (`status`, `join`, `leave`, `draw`, `vote`), and `STAKE_REFEREE_PKS` lets the public draw row take six externally supplied referee keys that the script neither generates nor funds (`externalRefereeKeys: 6`, `signersFundedByDeployer: 4`); what would settle the question is five people running the CLI themselves against a deployed contract. The project site also carries a browser referee panel that reads the deployed contract and lets a visitor's own wallet send `join`, `review2` and `adjudicate`; it holds no key and records funds only from the visitor's own wallet. The registry-majority and block-randomness limits of §6.30 are unchanged.

## 7. Limitations and Future Work

### 7.1 Implemented Limitations

- **Revocation persistence is opt-in.** Scenarios 01–05 leave the registry in process memory, so a restart clears it. A node that sets `revocationStorePath` reloads a JSONL log. Scenario 14 (§6.14) measures a loopback split: the verifier's only mesh peer is not the issuer, the token stays valid, and `syncRevocations` after the issuer joins makes `verify` reject it. Scenario 16 (§6.16) is one public-path delay. Scenario 17 (§6.17) is one loopback peer that recorded a revocation and did not relay it.
- **Identity continuity is one presented link.** A new Peer ID continues a chain only when the old subject signs a `peer-rotation` and the verifier is shown it (scenario 10, §6.10). The earlier token still verifies, because the old Peer ID embeds its key. This does not rotate the libp2p Peer ID itself and does not distribute the link.
- **Scale is unmeasured.** Scenarios 01–15 run as in-process nodes or as five containers on one Docker bridge. Scenario 16 is one public path and one delay sample. Behaviour at hundreds of nodes is not measured.
- **Max 8-hop chains.** This bounds verification cost but may be insufficient for deep organisational hierarchies.

### 7.2 Economic Sybil Resistance

AgentTrust provides cryptographic Sybil resistance (you cannot forge tokens for keys you don't hold) but not economic Sybil resistance (an adversary can generate unlimited fresh keypairs and request legitimate capabilities from cooperative issuers when issuance policy is off). Addressing economic cost requires either:
- **Staking / proof-of-work** at capability request time
- **Web of trust / transitive reputation** (peers only issue to nodes already trusted by other nodes they trust)
- **Rate limiting** at the issuer (outside the protocol)

**Minimal policy [MEASURED in §6.6].** Opt-in `AGENTRUST_ISSUE_LIMIT` / `AGENTRUST_ISSUE_WINDOW_MS` in `TrustManager.issue` rejects over-limit calls with `issuance limit exceeded` before signing. Scenario 06 records that negative test. It is a process-local counter, not economic security, and a restart clears it.

**Transitive issuance [MEASURED in §6.8].** Opt-in `setTransitiveIssuance` makes a non-root issuer sign only for a subject that already presents a chain rooted at a listed Peer ID. A missing chain and a self-signed chain both throw `subject lacks trusted capability` before signing. A listed root may still mint freely when issuance work is off. This is not stake or a shared reputation graph.

**Issuance work [MEASURED in §6.15].** Opt-in `AGENTRUST_ISSUE_WORK_BITS` requires a short-lived issuer challenge and a nonce bound to that issuer, the subject, the action, and the challenge. The verifier with the same policy rechecks the binding on the root token. Scenario 15 uses eight bits as a smoke test. Scenario 18 (§6.18) measures the same search at 18 bits on one CPU: 20 of 20 completed inside the 30 s challenge, median 54.298 ms, min 1.532 ms, max 379.014 ms, 0 expired. That is a bigger smoke test, not a difficulty wall. This is CPU cost before signing, not stake and not economic Sybil resistance.

### 7.3 Chain disclosure and zero-knowledge reputation

**Disclosure [MEASURED in §6.9].** Verification hands the verifier the full chain. A chain of depth *d* with distinct parties discloses the root issuer plus *d* subject Peer IDs (*d*+1). Scenario 09 records that count for depths 1 and 8 (2 and 9 Peer IDs).

**Hiding proof [MEASURED in §6.13].** An o1js proof can show a two-signature Pasta-curve chain, a clear revocation check, and a listed root without putting the intermediate key in the public inputs. It does not prove an Ed25519 libp2p delegation chain, and `verify` still requires those Peer IDs (scenario 12).

### 7.4 Revocation Completeness

GossipSub provides probabilistic eventual delivery, not guaranteed delivery. Scenario 14 (§6.14) shows one loopback split where the verifier's mesh peer is not the issuer and the stored revocation arrives only after `syncRevocations`. Scenario 16 (§6.16) records one public-path delay. Scenario 17 (§6.17) records one loopback peer that received a revocation and did not relay it. Neither is a loss rate. A revocation accumulator is not implemented.


## 8. Contribution to Resilient Networking

AgentTrust advances the libp2p ecosystem in the following ways:

- **Trust layer**: fills the gap between libp2p's identity (who you are) and authorisation (what you may do), enabling agentic deployments where nodes act autonomously on behalf of delegating entities.
- **No new infrastructure for the Ed25519 token path**: reuses Ed25519 keys, Noise protocol, and GossipSub already present in every libp2p node. The hiding proof in §6.13 adds o1js and does not verify those tokens.
- **Revocation via gossip**: integrates token invalidation with the existing mesh broadcast infrastructure, making revocation a first-class citizen of the P2P fabric rather than a centralised side-channel.
- **Open research problems surfaced**: ZK reputation, economic Sybil resistance, and identity continuity are clearly identified and framed as concrete future research targets for the libp2p community.


## 9. Conclusion

- I presented **AgentTrust, a lightweight trust protocol for libp2p** that enables autonomous nodes to issue, delegate, verify, and revoke capability tokens without any central authority. 

- The protocol is implemented as a proof-of-concept in JavaScript on Node.js, reproduced in a five-node Docker Compose testnet, and evaluated across nineteen local experiment scenarios covering delegation depth, revocation propagation, forgery and theft attempts, chain integrity, concurrent revocation, an issuer-local issuance-rate limit, a verifier root-issuer allowlist, transitive issuance by non-root issuers, Peer ID disclosure on the presented chain, a one-step subject rotation, a local capability score, and rejection of a chain whose intermediate Peer ID was removed. §6.13 records an o1js proof of a separate two-signature Pasta-curve chain. That proof does not cover the Ed25519 tokens. §6.14 records a loopback revocation split, not a WAN delay. §6.15 records opt-in issuance work with a short-lived challenge; it is not stake. §6.16 records one public-path revocation delay; it is not a loss rate or a delivery bound. §6.17 records one loopback peer that received a revocation and did not relay it. §6.18 records the measured millisecond cost of an 18-bit nonce search on one CPU; it is not stake. §6.19 records a verifier refusing an unstaked root and a slashed root, measured against an in-process lock registry. §6.20 records the same gate against a real `StakeLock` contract deployed to a private anvil chain: one sample of plumbing. §6.21 records the one evidence kind a verifier can recompute offline: a double issue. §6.23 records a 2-of-3 proposer threshold and a dispute window; a challenge now stops settlement and opens a review. §6.24 and §6.25 record the review verdicts, with one reviewer and then with two of three disjoint reviewers. §6.26 stakes the reviewers so a losing vote pays. §6.27 escalates a split verdict to a 3-of-5 second set. §6.28 adds a bounded appeal window. §6.22 is one measured Base Sepolia sample, with a single arbiter that is also the deployer. §6.29 measures the §6.27–§6.28 contract on Base Sepolia with 2-of-3 then 3-of-5 reviewers and an appeal window, funded from one deployer key so signer independence is not claimed. §6.30 draws that second set from a live, self-bonded registry after the verdict, seeded by the round's own state, and §6.31 repeats the draw on Base Sepolia; a registry majority still dominates the draw. All measured claims in this paper trace to committed result files; everything else is labelled not measured or proposed.
- I believe **AgentTrust provides a practical, near-term foundation for Trust-as-infrastructure in the libp2p ecosystem, and a concrete starting point for the deeper open problems of ZK reputation and economic Sybil resistance.**

<div align="center">
<img width="554" height="604" alt="atl" src="https://github.com/user-attachments/assets/62cc9740-feda-4ecf-8df7-7d15fd4d99e5" />
</div>

## References

- [Hardy1988] Hardy, N. (1988). *The Confused Deputy: (or why capabilities might have been invented).* ACM SIGOPS Operating Systems Review.

- [Miller2003] Miller, M., Yee, K., Shapiro, J. (2003). *Capability Myths Demolished.* Technical Report SRL2003-02, Systems Research Laboratory.

- [Perrin2018] Perrin, T. (2018). *The Noise Protocol Framework.* https://noiseprotocol.org/noise.html

- [UCAN2023] Fission / DAG House. (2023). *UCAN Specification v1.0.* https://github.com/ucan-wg/spec

- [Vyzovitis2020] Vyzovitis, D., Napora, Y., McCormick, D., Dias, D., Psaras, Y. (2020). *GossipSub: Attack-Resilient Message Propagation in the Filecoin and ETH2.0 Networks.* arXiv:2007.02754.

- [Wang2025] Wang, R. et al. (2025). *Agentic Peer-to-Peer Networks: From Content Distribution to Capability and Action Sharing.* arXiv:2603.03753.

- [Hu2025] Hu, Y. et al. (2025). *Inter-Agent Trust Models.* arXiv:2511.03434.

- [LLMesh] Nkovaturient. (2024). *LLMesh — GossipSub P2P chat mesh with embedded LLM nodes.* https://github.com/Nkovaturient/LLMesh

- [Rachax402] Nkovaturient. (2025). *Rachax402 — Agent discovery via ERC-8004 + x402.* https://github.com/Nkovaturient/Rachax402

- [Lattice] Nkovaturient. (2025). *Lattice — js-libp2p private solver mesh.* https://github.com/Nkovaturient/Lattice

- [libp2pSpecs] libp2p. (2025). *libp2p Specifications.* https://github.com/libp2p/specs

- [libp2pSec] libp2p. *Security Considerations.* https://libp2p.io/docs/security-considerations/

- [libp2pTrack04] libp2p. *Resilient Networking Research Track — Agentic Trust Structures.* https://libp2p.tech/research-track
