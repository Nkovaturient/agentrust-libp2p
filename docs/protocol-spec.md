# AgentTrust Protocol Specification

**Version:** 0.1.0 (Research Prototype)  
**Status:** Living draft — updated as experiments run; not a frozen RFC  
**Authors:** Nkovaturient (Neha Kumari)
**Co-author:** Cursor(models)-assisted

### Scope (Track 4 mapping)

| Theme | In spec / code | Measured in experiments (target) |
|-------|----------------|-------------------------------------|
| Capabilities | §2 | Scenarios 01–05 |
| Delegated trust | §3 (max depth 8) | 01 depth sweep; 04 integrity |
| Verifiable authorization | §2.3, §3.3 | Verify without issuer network contact |
| Revocation | §4 | 02, 05 (+ Docker gossip path) |
| Crypto Sybil (forgery) | §5 | 03 |
| Issuer-local issue rate limit | Outside protocol (env on `issue`) | 06 (local); not economic Sybil |
| Root-issuer allowlist | Verifier-local policy on `verify` | 07 (local); not a directory |
| Transitive issuance | Non-root `issue` requires a trusted-root chain | 08 (local); not stake or PoW |
| Reputation | Local score after `verify` | 11 (local); topic unused; score does not change verify |
| Identity continuity | Presented `peer-rotation` for one delegation step | 10 (local); does not rotate the libp2p Peer ID |
| Privacy / ZK | o1js two-signature proof §6.13; Ed25519 chains still disclosed | 13 (local). Not a libp2p Peer ID proof |
| Revocation mesh split | Verifier's only mesh peer is not the issuer | 14 (local loopback); not WAN |
| Issuance work | Short-lived challenge + subject/issuer-bound nonce on root mint | 15 (local); CPU cost, not stake |
| Issuance work cost at 18 bits | Same search, higher bit target, 20 searches with a deadline | 18 (local); bigger smoke test, not a difficulty wall |
| Stake gate on roots | Verifier-local `setStakeRequirement` over a pinned lock snapshot | 19 (local); in-process registry, not a chain |
| Stake sample on a contract | Same policy, snapshot read from `StakeLock.sol` over JSON-RPC | 20 (one anvil sample); no public network |
| Slashing evidence | `evidenceHash` over a canonical double-issue envelope; verifier recomputes offline | 21 (local); binds the hash, does not judge it |
| Proposer threshold | K-of-N distinct proposer approvals + dispute window before `settle` | 23 (anvil); set is a constructor choice |
| Challenge adjudication | Bonded challenge, reviewer verdict, bonds forfeited on the losing side | 24 (1-of-1), 25 (2-of-3 disjoint) on anvil |
| Reviewer stake | Review vote carries `reviewerBond`; the losing side forfeits to the treasury | 26 (anvil); flat bond, captured quorum still wins |
| Escalation | Split first-level verdict moves to a disjoint second reviewer set (3-of-5) | 27 (anvil); one-shot; sets are a constructor choice unless scenario 30's registry draw is on |
| Appeal window | Upheld verdict held; bonded appeal reopens the second set | 28 (anvil); one appeal, not iterated |
| Reviewer registry and draw | Anyone joins with their own bond; `drawSize` members are drawn from the registry after a split verdict, seeded by the round's state | 30 (anvil); block-randomness seed, a registry majority still dominates the draw |
| Settlement ordering | Stakes zeroed and state closed before any ETH leaves; `nonReentrant` on `settle`/`adjudicate`/`withdraw`; no vote after `reviewUnlock` | 26 (hostile-reviewer contract; a pay-before-clear mutation fails the row) |
| Public-network gate | Same gate on Base Sepolia, confirmations pinned in the snapshot | 22 (fork-verified; public row needs a funded key) |
| Public-path revocation delay | Verifier-local time from the revoke request until the local registry has the token | 16 (one public sample); not a loss rate |
| Received revocation not relayed | Middle mesh peer records the event and does not forward it | 17 (local loopback); not a loss rate |

**Out of trust boundary:** HTTP endpoints used only to **orchestrate** multi-container experiment runs (issue/delegate/verify/revoke commands). They are not part of the authorization protocol and must not be deployed as a production API.

---

## 1. Overview

AgentTrust defines a lightweight, cryptographically verifiable trust protocol layered atop js-libp2p. It introduces three primitives:

1. **Capability Token** — a signed assertion that peer X has permission to perform action Y
2. **Delegation Chain** — a linked list of tokens proving that permission was transitively granted
3. **Revocation Event** — a signed notice that a token (and all its descendants) is no longer valid

All primitives use the Ed25519 keypairs already present in every libp2p PeerID. No new key infrastructure is required.

---

## 2. Capability Token

### 2.1 Structure

A Capability Token is a JSON object with the following fields:

```json
{
  "version": "agentrust/0.1",
  "tokenId":  "<uuid-v4>",
  "issuer":   "<PeerID of the issuing node>",
  "subject":  "<PeerID of the peer receiving the capability>",
  "action":   "<string — scoped action label, e.g. 'relay:forward'>",
  "scope":    "<optional string — resource or context constraint>",
  "issuedAt": "<ISO 8601 timestamp>",
  "expiresAt":"<ISO 8601 timestamp or null>",
  "delegatable": true | false,
  "parentTokenId": "<tokenId of parent or null if root>",
  "signature": "<base64url-encoded Ed25519 signature over canonical payload>"
}
```

### 2.2 Canonical Payload for Signing

The signature is computed over the UTF-8 bytes of the JSON-serialised object **excluding** the `signature` field, with keys sorted lexicographically:

```
SIGN( Ed25519_private_key_of_issuer,
      JSON.stringify(token_without_signature, sorted_keys) )
```

### 2.3 Token Verification

A verifier checks:
1. `issuer` PeerID matches the public key used to verify `signature` ✓
2. Signature is valid ✓
3. `expiresAt` has not passed ✓
4. `tokenId` is not present in the local Revocation Registry ✓
5. If `parentTokenId` is set, the parent token also passes all checks ✓ (recursive)
6. `subject` matches the PeerID of the peer presenting the token ✓

For an Ed25519 issuer, step 1 uses the public key embedded in the Peer ID (`peerIdFromString(issuer).publicKey` in `TrustManager._resolvePublicKey`). That resolves the key without a directory. It does not decide that this Peer ID is an allowed root issuer. Verifiers may call `setTrustedRootIssuers`; when set, a root whose issuer is absent is rejected with `untrusted root issuer` after the root signature verifies (scenario 07). Default is unrestricted. `registerPeer` supplies a key only when the Peer ID does not embed one, and it does not override an embedded Ed25519 key.

---

## 3. Delegation Chain

### 3.1 Structure

A Delegation Chain is an ordered array of Capability Tokens:

```json
[
  { /* root token: issuer=A, subject=B, parentTokenId=null */ },
  { /* delegated token: issuer=B, subject=C, parentTokenId=<root.tokenId> */ }
]
```

### 3.2 Chain Validity Rules

- The first token in the chain must have `parentTokenId: null` (root)
- Each subsequent token's `issuer` must equal the previous token's `subject`
- Each token must individually pass all verification checks (§2.3)
- Each token except the last must have `delegatable: true`
- Maximum chain depth: **8 hops** (implementation limit to bound verification cost)

### 3.3 Verification Algorithm

```
function verifyChain(chain, claimedSubject):
  if chain is empty → REJECT
  if chain.length > 8 → REJECT
  for i = 0 to chain.length - 1:
    token = chain[i]
    if not verifyToken(token) → REJECT
    if i > 0 and chain[i-1].subject != token.issuer → REJECT
    if i < chain.length - 1 and token.delegatable == false → REJECT
  if chain.last.subject != claimedSubject → REJECT
  return ACCEPT
```

---

## 4. Revocation

### 4.1 Revocation Event Structure

```json
{
  "version":   "agentrust/0.1",
  "type":      "revocation",
  "tokenId":   "<tokenId being revoked>",
  "revokedBy": "<PeerID of the revoker — must be the original issuer>",
  "reason":    "<optional human-readable string>",
  "timestamp": "<ISO 8601>",
  "signature": "<Ed25519 signature by revokedBy over canonical payload>"
}
```

### 4.2 Propagation

Revocation events are broadcast via GossipSub on the topic:

```
/agentrust/1.0.0/revocations
```

Every node maintains one **Revocation Registry** (`tokenId → RevocationEvent`). With no store path the map is process memory, which is what scenarios 01–05 use. With `revocationStorePath`, `record` appends the signed event as one JSON line and a later process loads that file. The first `tokenId` wins. On receiving a revocation event, a node:

1. Verifies the signature (the `revokedBy` Peer ID’s embedded Ed25519 key, or a cached key when the Peer ID has none)
2. Adds `tokenId` to its local registry
3. Propagates via GossipSub (handled by GossipSub mesh automatically)

GossipSub’s message cache (5 heartbeats, 120 second seen TTL in `@chainsafe/libp2p-gossipsub`) is not the partition heal. After a connection opens, `TrustManager.syncRevocations` republishes stored events on the same topic once the mesh is non-empty. A peer records a republished event only after the signature check. During a split, a node that has not received the event still accepts the token. “Consistent” means both registries contain the `tokenId` after that sync. This pass states no delivery-time bound.

**Cascade revocation:** Revoking a token also implicitly invalidates all tokens whose `parentTokenId` chains back to it. Verifiers check the entire chain.

### 4.3 Revocation Timing (Research Question)

Experiments record **wall-clock propagation** until a verifier’s local registry contains the `tokenId` (scenario 02, 05). We report numbers from **local in-process** and **multi-container Docker** runs separately. Docker measures **separate libp2p processes**, not geographic WAN delay. Scenario 14 measures a loopback mesh split. Scenario 16 is one public-path delay sample and is not part of `npm run experiment`. Scenario 17 is one loopback peer that recorded a revocation and did not relay it. A loss rate is **future work** (see `threat-model.md`). Scenario 18 is a local cost measurement of the issuance nonce search at 18 bits (20 trials, `findMs` median 54.298 ms, min 1.532 ms, max 379.014 ms, 0 expired) and is not part of `npm run experiment`'s Docker mode. Scenario 19 is a local stake gate over an in-process lock registry; `verify` reads a pinned snapshot and never dials a chain, and a snapshot older than `maxAgeMs` is refused as `root stake stale`.

---

## 5. Sybil Resistance

### 5.1 Threat Model (brief)

An attacker creates many PeerIDs (Sybil nodes) and attempts to:
- **Forge** a capability token (cannot — requires the issuer's Ed25519 private key)
- **Replay** a revoked token (fails — revocation registry blocks it)
- **Eclipse** the revocation broadcast (partially mitigated by GossipSub mesh fanout)

### 5.2 Prototype Limitation

This prototype implements **cryptographic Sybil resistance** (forgery is impossible) but **not economic Sybil resistance** (an attacker can still create many valid PeerIDs at zero cost). Full Sybil resistance requires staking or proof-of-work, which is noted as future work.

---

## 6. GossipSub Topics

| Topic | Purpose |
|---|---|
| `/agentrust/1.0.0/revocations` | Broadcast revocation events |
| `/agentrust/1.0.0/trust-gossip` | Reserved. Scenario 11 keeps the score local and does not publish here |

---

## 7. Limitations and Non-Goals (Honest)

- **Hiding proof is a separate o1js program.** Scenario 13 proves a fixed two-signature Pasta-curve chain and leaves the intermediate key out of the public inputs. `verify` of an Ed25519 chain still requires every Peer ID. The proof is not gossiped.
- **Persistence is opt-in.** Without `revocationStorePath`, a restart clears the revocation map. With that path, the JSONL log reloads. Scenarios 01–05 do not set the path. Scenario 14 measures a loopback split and heal. Scenario 16 is one public-path delay sample. Loss is not measured.
- **No cross-chain or cross-protocol interoperability.** Tokens are AgentTrust-specific.
- **Max 8-hop chains.** Deeper chains are rejected to bound verification cost.
- **No token rotation protocol.** Expiry is enforced but rotation is manual.

---

## 8. Protocol ID

```
/agentrust/1.0.0
```

Used as the libp2p stream protocol ID for direct peer-to-peer capability exchange (distinct from GossipSub broadcast).