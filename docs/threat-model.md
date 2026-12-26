# AgentTrust Threat Model

**Version:** 0.1.0  
**Status:** Living draft — extends as scenarios and adversarial tests grow

### Research focus (v0.1)

We **prove:** signed capabilities, delegation chains (≤ 8), offline verification, gossip-backed revocation, and **cryptographic** forgery rejection.

We **do not prove (yet):** stake with a real on-chain asset (scenario 15 is CPU cost before a root signs, not economic Sybil), a shared/distributed root-of-trust directory (scenario 07 is verifier-local allowlist only), global reputation beyond a local verified-token count (scenario 11 does not publish scores), privacy-preserving verification of Ed25519 chains, libp2p Peer ID rotation (scenario 10 is one presented subject link), or a revocation loss rate. Scenario 14 is a loopback mesh split. Scenario 16 is one public-path delay sample. Scenario 17 is one loopback peer that recorded a revocation and did not relay it. Tracker: `docs/STATUS.md`.

---

## 1. System Model

We consider a libp2p network of N peers. Each peer has:
- A unique **PeerID** derived from an Ed25519 keypair
- A local **Revocation Registry** (process memory, or a JSONL file when `revocationStorePath` is set)
- A **TrustManager** instance that can issue, verify, and revoke capability tokens

Peers communicate over:
- **Noise-encrypted streams** (libp2p Noise protocol) for direct capability exchange
- **GossipSub mesh** for revocation broadcast

**Experiment orchestration (Docker):** a runner may invoke **HTTP control APIs** on role containers to trigger `issue` / `delegate` / `verify` / `revoke`. That channel is **out of band** for trust: attackers in our model are not assumed to gain TLS/admin access to those ports. Trust artifacts remain signed tokens and signed revocation events on GossipSub.

---

## 2. Adversary Model

### 2.1 Capabilities of the Adversary

We assume an adversary who can:
- **Create arbitrarily many PeerIDs** (Sybil attack) at zero cost
- **Observe** all GossipSub messages (network is not fully private)
- **Delay** message delivery by up to some bounded time Δ (partial synchrony)
- **Drop** messages with probability p (lossy network)
- **Attempt to forge** capability tokens for keys they do not hold

We assume the adversary **cannot**:
- Break Ed25519 signatures (standard cryptographic assumption)
- Compromise the private key of a legitimate peer
- Control more than f < N/3 peers simultaneously (for liveness arguments)

### 2.2 Attack Scenarios Tested in Experiments

| Attack | Scenario | Expected Defence |
|---|---|---|
| Token forgery | `scenario-03-sybil-probe` | Signature verification rejects — PASS |
| Revoked token replay | `scenario-02-revocation-timing` | Revocation registry blocks — PASS |
| Delegation forgery (non-delegatable token re-used) | `scenario-03-sybil-probe` | Chain check rejects — PASS |
| Sybil eclipse of revocation broadcast | `scenario-14-revocation-eclipse` | The other mesh peer is not the issuer, so it never has the event to drop. Not WAN |
| Received revocation not relayed | `scenario-17-revocation-drop` | The only mesh peer recorded the event and did not relay it. Loopback, not a loss rate |
| Revocation during a loopback split, then heal after issuer restart | `packages/node/test/revocation-partition.test.js` | Restart-from-JSONL Jest. Scenario 14 is the measured mesh split and does not restart the issuer |
| Broken chain linkage / wrong parent | `scenario-04` | `verifyChain` rejects — PASS |
| Concurrent revocations | `scenario-05` | Both IDs in registry before reject |
| Untrusted root with valid signature | `scenario-07-root-allowlist` | Allowlisted root accepts; stranger root → `untrusted root issuer` |
| Non-root mint to a stranger | `scenario-08-transitive-issuance` | Stranger and self-signed chain throw `subject lacks trusted capability`; proven subject is issued |
| Chain disclosure | `scenario-09-chain-disclosure` | Depth *d* shows *d*+1 Peer IDs |
| Hidden chain proof | `scenario-13-zk-chain` | o1js accepts a two-signature chain and omits the intermediate key. Not an Ed25519 Peer ID proof |
| Revocation mesh split | `scenario-14-revocation-eclipse` | Verifier has a mesh peer who is not the issuer and still accepts; sync then rejects. Loopback, not WAN |
| Offline-precomputed issuance work | `scenario-15-issuance-work` | Issuer challenge must be live; nonce bound to issuer + subject. 8 bits is a smoke test |
| Free challenge veto | `scenario-24-challenge-adjudication` | A challenge needs a bond and a review verdict; a rejected proposal forfeits the proposer bond, an approved one forfeits the challenge bond |
| Captured 2-of-3 quorum | `scenario-27-escalated-review` | A split first-level verdict escalates to a disjoint 3-of-5 set; a captured 2-of-3 cannot settle alone. Second set is chosen at deployment unless the registry draw is on |
| Captured second set at deployment | `scenario-30-registry-draw` | With `drawSize > 0` the second set does not exist until a split verdict; three members are drawn from a live registry after the verdict, seeded by the round's state plus `prevrandao` and the block time. A registry majority still dominates the draw, and a party controlling both blocks can bias the seed |
| Registry griefing | `scenario-30-registry-draw` | Joining needs a bond (`join()` payable), a member who was not drawn is refused as `not reviewer`, a drawn vote still needs `reviewerBond`, and leaving does not exit a draw already recorded |
| Wrongful slash before finality | `scenario-28-appeal-window` | Upheld verdict held 3600 s; appeal with 0.002 ETH bond reopens a 3-of-5 review that can cancel. One appeal only |
| Reentrancy through a reviewer's `receive()` | `scenario-26-reviewer-stake` | `ReentrantReviewer.sol` reenters `adjudicate`; stakes are zeroed before any payout, state closes before interactions, and `nonReentrant` guards `settle`/`adjudicate`/`withdraw`. The nested call fails, the attacker gets one bond, an unrelated bond is untouched. A mutation that pays before clearing state fails the test |
| Late vote after the review window | `scenario-26-reviewer-stake` | `review` refuses a vote once `reviewUnlock` has passed (`lateVoteRefused`), so a lapsed round cannot be flipped; the lapse cancels |
| Hostile payee that reverts on receive | `scenario-26-reviewer-stake` | Its share is skipped and stays in the lock; the settlement still completes (`receiveRevertDoesNotBlock`, `skippedShareRetained`) |
| Reentry from a losing-side voter's refund | `scenario-26-reviewer-stake` | A decided round pays the losing side nothing (no callback); a lapsed round refunds it once and both reentry attempts fail |
| Accounting drift / double pay | `scenario-26-reviewer-stake` | `balance == Σ accountedFor(hash)` after every round, across rows 23–26 deployments; a pay-without-reducing-units mutation fails the row |
| Reviewer with nothing at stake | `scenario-26-reviewer-stake` | A review must carry `reviewerBond`; the losing side of a decided verdict forfeits it. A captured quorum still wins |
| Colluding reviewer | `scenario-25-multisig-adjudication` | 2-of-3 disjoint reviewer set; outsider and proposer keys refused as `not reviewer`. Reviewers are unstaked |
| Single colluding arbiter | `scenario-23-arbiter-threshold` | 2-of-3 approvals plus the dispute window before funds move; a challenge cancels. The set is a constructor choice and proceeds go to one address |
| Public-network gate | `scenario-22-stake-public-sample` | Same gate on Base Sepolia; two confirmations on a centralised sequencer, one sample |
| Malicious arbiter order | `scenario-21-slash-evidence` | A slash must carry an evidence hash over a double issue; a bare slash is refused as `root stake evidence missing`. The contract cannot judge the evidence, and a challenge has no adjudication |
| Stake sample on a real contract | `scenario-20-stake-sample` | One `StakeLock.sol` deployment on anvil: missing → accepted after lock → rejected after slash. Private test chain, one arbiter with no dispute process |
| Unstaked or slashed root | `scenario-19-stake-gate` | Verifier refuses a root with no live lock (`root stake missing` / `expired` / `slashed`); a slashed root cannot sign. In-process registry, not a chain |
| Issuance work cost | `scenario-18-issuance-cost` | Same SHA-256 search at 18 bits: 20 of 20 completed inside 30 s, 0 expired, median 54.298 ms on one CPU. Bigger smoke test, not a difficulty wall |

---

## 3. Trust Assumptions

- **Root issuers are a policy choice.** Default verify accepts any valid-signature root. With `setTrustedRootIssuers`, only listed Peer IDs are accepted as roots (scenario 07). If a trusted root is compromised, all its tokens and descendants are compromised — analogous to a CA compromise.
- **GossipSub mesh** delivers revocations while peers stay in the mesh, and does not guarantee timing bounds in adversarial conditions. A split that outlives the message cache needs `syncRevocations` on the same topic.
- **PeerID freshness** is not verified — a peer could reuse an old PeerID. Scenario 10 lets a new Peer ID extend one chain when the old subject signs a rotation and the verifier is shown it. That link is not gossiped, and the node's libp2p Peer ID does not change.

---

## 4. Limitations Acknowledged

1. **Economic Sybil resistance** (staking) is not implemented. An opt-in issuer-local `issue()` rate limit (`AGENTRUST_ISSUE_LIMIT` / `AGENTRUST_ISSUE_WINDOW_MS`) is a measured negative test of in-process policy only (`scenario-06-issuance-flood`, paper §6.6). Opt-in issuance work (`AGENTRUST_ISSUE_WORK_BITS`) requires a short-lived issuer challenge and a nonce bound to that issuer and subject (`scenario-15-issuance-work`, paper §6.15). Scenario 15 uses **8 bits as a smoke-test constant**, not a real-world difficulty. Work ground before the issuer's challenge, or for another issuer, is rejected. A well-resourced attacker can still grind after receiving a live challenge and inside its lifetime. Scenario 18 (`scenario-18-issuance-cost`, paper §6.18) raises the target to 18 bits for one measured run: 20 of 20 searches completed inside the 30 s challenge, 0 expired, `findMs` median 54.298 ms (min 1.532, max 379.014) on one CPU. A machine with more hash rate finishes sooner, so this is a bigger smoke test, not a wall. Scenario 19 (`scenario-19-stake-gate`, paper §6.19) adds an opt-in stake gate: a verifier refuses a root with no live lock, an expired lock, or a slashed lock, and a descendant chain inherits that status. The lock is an in-process registry, so this measures verifier policy and the token-level consequence, not economic security; there is no arbiter, no slashing evidence, and no stake-size calibration. Scenario 20 (`scenario-20-stake-sample`, paper §6.20) repeats the gate against `contracts/src/StakeLock.sol` on a private anvil chain: one bond, one arbiter address, no public network. Scenario 21 (`scenario-21-slash-evidence`, paper §6.21) binds a slash to a double-issue evidence hash a verifier recomputes offline and refuses a slash with no evidence hash; it proves one narrow fact (a key signed twice), not an off-chain breach, and the dispute window delays rather than adjudicates. Scenario 23 requires 2-of-3 distinct proposer approvals before `settle`; a challenge stops settlement and opens a review. Scenarios 24 and 25 adjudicate that review: a bonded challenge, a reviewer verdict, bonds forfeited on the losing side, and a lapsed round cancelling fail-open. Scenario 26 makes the review vote carry a bond, so the side that loses a decided verdict pays; a captured 2-of-3 still wins and keeps its bonds, and a lapsed round refunds everyone, so this prices dissent, not capture.

2. **Revocation propagation delay** means there is a window between revocation issuance and universal propagation during which a revoked token may be accepted. Scenario 14 measures that window on loopback when the verifier's mesh peer is not the issuer (paper §6.14). Scenario 16 records one public-path sample (`propagationMs` 212.035, `pathRttMs` 206.395). Scenario 17 records one loopback peer that received a revocation and did not relay it. Neither is a loss rate or a delivery bound.

3. **Ed25519 chains are still fully disclosed.** Scenario 09 records that depth *d* shows *d*+1 distinct Peer IDs (paper §6.9). Scenario 12 rejects a redacted Ed25519 chain. Scenario 13 is an o1js proof for a different two-signature chain (paper §6.13). It does not prove those Peer IDs.

4. **Revocation state.** Scenarios 01–05 keep the registry in process memory, so a restart clears it. A node that sets `revocationStorePath` reloads an append-only JSONL log. That log is local state the node already accepted. Other peers still check the signature before recording a republished event. A split longer than GossipSub’s message cache is healed by `syncRevocations` on the same topic, not by the cache. The loopback Jest test checks that path. It does not measure eclipse or WAN delay.

---

## 5. What This Prototype Does NOT Claim

- It does not claim to provide production-grade security.
- It does not claim to solve the identity continuity problem.
- It does not claim to implement anonymous or private trust.
- It does not claim economic Sybil resistance.

These are research gaps that the paper identifies and proposes as future directions.