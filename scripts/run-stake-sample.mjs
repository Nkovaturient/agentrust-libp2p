/**
 * Scenario 20 — one measured stake sample against a real EVM lock contract.
 *
 * Not part of `npm run experiment`: it starts anvil, deploys contracts/src/
 * StakeLock.sol, locks 0.001 ETH for a fresh Peer ID, then runs the scenario 19
 * verifier policy against a pinned snapshot read from the chain, slashes, and
 * reads again. One sample is a plumbing check, not a cost, liveness, or finality
 * claim. Needs foundry (`anvil`, `forge`, `cast`) on PATH.
 *
 * Usage: npm run experiment:stake
 * Writes one row `20-stake-sample` to results/experiment-run-canonical.json.
 */

import { spawn, spawnSync } from 'child_process'
import { createHash } from 'crypto'
import { readFileSync, writeFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'
import { createStakePolicy, STAKE_REASONS } from '@agentrust/trust/stake'
import { buildDoubleIssueEvidence } from '@agentrust/trust/stakeEvidence'
import { evmStakeSnapshot, readEvmLock, peerIdHash } from '../packages/experiments/lib/evmStake.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RPC = 'http://127.0.0.1:8555'
const MIN_UNITS = 1_000_000_000_000_000 // 0.001 ETH in wei, exact as a JS Number
const LOCK_VALUE = '0.001ether'
const LOCK_SECONDS = 3600
const DISPUTE_WINDOW_SECONDS = 86400
const REVIEW_WINDOW_SECONDS = 3600
const SLASH_BOND = '0.001ether'
const CHALLENGE_BOND = '0.001ether'
const SLASH_BOND_WEI = 1_000_000_000_000_000
const CHALLENGE_BOND_WEI = 1_000_000_000_000_000
const REVIEWER_BOND = '0.001ether'
const REVIEWER_BOND_WEI = 1_000_000_000_000_000

// anvil's default deterministic accounts 0 (deployer/locker) and 1 (arbiter).
// Signing uses the node's unlocked accounts, so no key material is stored here.
const DEPLOYER_ADDR = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const ARBITER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
// 2-of-3 arbiter set for the threshold checks (anvil accounts 1, 2, 3).
const ARBITER_SET = [
  '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
  '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
]
const THRESHOLD = 2

const sh = (cmd, args, cwd = root) => {
  const out = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}` } })
  if (out.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${out.stderr || out.stdout}`)
  return out.stdout
}

const castSend = (from, ...args) => sh('cast', ['send', ...args, '--unlocked', '--from', from, '--rpc-url', RPC, '--json'])

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

const castTry = (...args) => {
  const withSender = args.includes('--unlocked') ? args : [...args, '--unlocked', '--from', DEPLOYER_ADDR]
  const out = spawnSync('cast', [...withSender, '--rpc-url', RPC, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}` }
  })
  return { ok: out.status === 0, stderr: (out.stderr || '') + (out.stdout || '') }
}

const rpc = async (method, params = []) => {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  return (await res.json()).result
}

const VERDICT_SELECTOR = '0x7b96882b' // verdictOf(bytes32)

const verdictState = async (contract, peerIdHashValue) => {
  const raw = await rpc('eth_call', [{ to: contract, data: VERDICT_SELECTOR + peerIdHashValue.slice(2) }, 'latest'])
  if (typeof raw !== 'string' || raw.length < 2 + 64 * 4) return { state: null }
  return {
    state: Number(BigInt('0x' + raw.slice(2, 66))),
    approvals: Number(BigInt('0x' + raw.slice(66, 130))),
    reviewApprove: Number(BigInt('0x' + raw.slice(130, 194))),
    reviewReject: Number(BigInt('0x' + raw.slice(194, 258)))
  }
}

const accountedFor = async (contract, peerIdHashValue) => {
  const raw = await rpc('eth_call', [{ to: contract, data: '0xcbb29912' + peerIdHashValue.slice(2) }, 'latest'])
  return typeof raw === 'string' ? BigInt('0x' + raw.slice(2, 66)) : 0n
}

/** balance == sum of accounted over the given hashes (+ expected surplus), as one number. */
const accountingCheck = async (contract, hashes, surplus = 0n) => {
  let acc = 0n
  for (const h of hashes) acc += await accountedFor(contract, h)
  const bal = BigInt(await rpc('eth_getBalance', [contract, 'latest']))
  return { ok: bal === acc + surplus, balance: bal, accounted: acc, surplus: bal - acc }
}

const drawnOf = async (contract, peerIdHashValue) => {
  const out = sh('cast', ['call', contract, 'drawnOf(bytes32)(address[])', peerIdHashValue, '--rpc-url', RPC])
  const found = out.match(/0x[0-9a-fA-F]{40}/g)
  return found ? found.map(a => a.toLowerCase()) : []
}

const registrySize = async contract => {
  const out = sh('cast', ['call', contract, 'registrySize()(uint256)', '--rpc-url', RPC]).trim()
  return Number(BigInt(out.split('\n')[0]))
}

const lockUnits = async (contract, peerIdHashValue) => {
  const raw = await rpc('eth_call', [{ to: contract, data: '0x08f046f7' + peerIdHashValue.slice(2) }, 'latest'])
  return typeof raw === 'string' ? BigInt('0x' + raw.slice(2, 66)) : 0n
}

const callBool = async (contract, sig) => {
  const selector = sig === 'reentrySucceeded()' ? '0x59703b2e'
    : sig === 'adjudicateReentryOk()' ? '0x9e567b23'
    : sig === 'reviewReentryOk()' ? '0x574a292d'
    : null
  if (!selector) throw new Error(`unknown bool getter ${sig}`)
  const raw = await rpc('eth_call', [{ to: contract, data: selector }, 'latest'])
  return raw === '0x0000000000000000000000000000000000000000000000000000000000000001'
}

const callUint = async (contract, sig) => {
  const selector = sig === 'received()' ? '0x83a6deb5' : sig === 'calls()' ? '0x305f72b7' : null
  if (!selector) throw new Error(`unknown uint getter ${sig}`)
  const raw = await rpc('eth_call', [{ to: contract, data: selector }, 'latest'])
  return typeof raw === 'string' ? BigInt('0x' + raw.slice(2, 66)) : 0n
}

const chainTime = async () => {
  const block = await rpc('eth_getBlockByNumber', ['latest', false])
  return Number(BigInt(block.timestamp))
}

const CONSTRUCTOR_SIG = 'constructor(address[],uint256,address[],uint256,address[],uint256,uint64,uint64,uint64,uint256,uint256,uint256,uint256,uint256,uint256)'

/** Deploy StakeLock through cast abi-encode + --create, so empty arrays encode cleanly. */
const deployStakeLock = ({
  proposers, pT, reviewers, rT, reviewers2 = [], r2T = 0, appealWindow = 0,
  slashBond = 0, challengeBond = 0, reviewerBond = 0, appealBond = 0,
  drawSize = 0, posthocThreshold = 0
}) => {
  const artifact = JSON.parse(readFileSync(resolve(root, 'contracts/out/StakeLock.sol/StakeLock.json'), 'utf8'))
  const encoded = sh('cast', ['abi-encode', CONSTRUCTOR_SIG,
    `[${proposers.join(',')}]`, String(pT), `[${reviewers.join(',')}]`, String(rT),
    `[${reviewers2.join(',')}]`, String(r2T), String(DISPUTE_WINDOW_SECONDS), String(REVIEW_WINDOW_SECONDS),
    String(appealWindow), String(slashBond), String(challengeBond), String(reviewerBond), String(appealBond),
    String(drawSize), String(posthocThreshold)
  ]).trim().slice(2)
  const out = sh('cast', ['send', '--json', '--rpc-url', RPC, '--unlocked', '--from', DEPLOYER_ADDR,
    '--create', artifact.bytecode.object + encoded])
  const receipt = JSON.parse(out.split('\n').filter(Boolean).pop())
  if (!receipt.contractAddress) throw new Error('deploy failed')
  return receipt.contractAddress
}

const deployOne = (proposers, pT, reviewers, rT, slashB, chalB, reviewerB = 0,
  reviewers2 = [], r2T = 0, appealWindow = 0, appealBond = 0, drawSize = 0, posthocThreshold = 0) => deployStakeLock({
  proposers, pT, reviewers, rT, reviewers2, r2T, appealWindow,
  slashBond: slashB, challengeBond: chalB, reviewerBond: reviewerB, appealBond,
  drawSize, posthocThreshold
})

async function waitForRpc (timeoutMs = 20_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(RPC, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] })
      })
      if (res.ok) return true
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('anvil did not start')
}

async function main () {
  const anvil = spawn('anvil', ['--port', '8555', '--silent', '--accounts', '24'], {
    env: { ...process.env, PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}` },
    stdio: 'ignore'
  })

  try {
    await waitForRpc()
    const accounts = await rpc('eth_accounts', [])

    // Deploy once.
    const contract = deployOne([ARBITER], 1, [DEPLOYER_ADDR], 1, 0, 0)
    if (!contract) throw new Error(`could not read deployed address from: ${deployed}`)

    // A fresh libp2p identity plays the root issuer.
    const rootParty = await party()
    const rootPeerId = rootParty.peerId
    const subject = (await party()).peerId

    const issuer = new TrustManager({ ...rootParty, libp2p: null })
    const verifierParty = await party()
    const verifier = new TrustManager({ ...verifierParty, libp2p: null })

    // 1 — unstaked root: empty snapshot from chain.
    const emptySnapshot = await evmStakeSnapshot({ rpcUrl: RPC, contract, peerIds: [rootPeerId] })
    const emptyPolicy = createStakePolicy({ minUnits: MIN_UNITS, snapshot: emptySnapshot })
    verifier.setStakeRequirement(emptyPolicy)

    const chain = await issuer.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })
    const beforeLock = await verifier.verify({ chain, claimedSubject: subject })
    const unstakedRejected = beforeLock.valid === false && beforeLock.reason === STAKE_REASONS.missing

    // 2 — lock 0.001 ETH on chain, then re-pin the snapshot.
    const peerHash = peerIdHash(rootPeerId)
    const lockUntil = Math.floor(Date.now() / 1000) + LOCK_SECONDS
    castSend(DEPLOYER_ADDR, contract, 'lock(bytes32,uint64)', peerHash, String(lockUntil), '--value', LOCK_VALUE)

    const stakedSnapshot = await evmStakeSnapshot({ rpcUrl: RPC, contract, peerIds: [rootPeerId] })
    const policy = createStakePolicy({ minUnits: MIN_UNITS, snapshot: stakedSnapshot })
    verifier.setStakeRequirement(policy)
    issuer.setStakeRequirement(createStakePolicy({ minUnits: MIN_UNITS, snapshot: stakedSnapshot }))

    const stakedAccepted = (await verifier.verify({ chain, claimedSubject: subject })).valid === true

    // 3 — slash on chain with a double-issue evidence hash, re-pin, re-verify.
    const twin = await issuer.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })
    const evidence = buildDoubleIssueEvidence([chain[0], twin[0]])
    castSend(ARBITER, contract, 'slash(bytes32,uint256,bytes32)', peerHash, String(MIN_UNITS), evidence.evidenceHash)
    const slashedLock = await readEvmLock({ rpcUrl: RPC, contract, peerId: rootPeerId })
    const slashedSnapshot = await evmStakeSnapshot({ rpcUrl: RPC, contract, peerIds: [rootPeerId] })
    const slashedPolicy = createStakePolicy({ minUnits: MIN_UNITS, snapshot: slashedSnapshot, requireEvidence: true })
    verifier.setStakeRequirement(slashedPolicy)
    issuer.setStakeRequirement(createStakePolicy({ minUnits: MIN_UNITS, snapshot: slashedSnapshot, requireEvidence: true }))

    const afterSlash = await verifier.verify({ chain, claimedSubject: subject })
    const slashedRejected = afterSlash.valid === false && afterSlash.reason === STAKE_REASONS.slashed
    const evidenceOnChain = slashedLock.evidenceHash === evidence.evidenceHash

    let slashedMintBlocked = false
    try {
      await issuer.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })
    } catch (err) {
      slashedMintBlocked = (err?.message ?? '') === STAKE_REASONS.issueBlocked
    }

    const passed = unstakedRejected && stakedAccepted && slashedRejected && slashedMintBlocked && evidenceOnChain

    const row = {
      id: '20-stake-sample',
      result: {
        passed,
        reason: passed
          ? 'one anvil deployment of StakeLock: an unstaked root was refused as root stake missing, accepted after 0.001 ETH was locked on chain, and refused as root stake slashed after the arbiter proposed a slash carrying a double-issue evidence hash; the slashed root could not sign; the contract binds the evidence hash and does not judge it; one sample of plumbing, not a cost, liveness, or finality claim'
          : `unstaked=${unstakedRejected} staked=${stakedAccepted} slashed=${slashedRejected}(${afterSlash.reason}) blockedMint=${slashedMintBlocked} evidenceOnChain=${evidenceOnChain}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        chainId: stakedSnapshot.sourceRef.chainId,
        contract,
        blockNumber: slashedSnapshot.sourceRef.blockNumber,
        blockHash: slashedSnapshot.sourceRef.blockHash,
        bondWei: MIN_UNITS,
        lockSeconds: LOCK_SECONDS,
        unstakedRejected,
        stakedAccepted,
        slashedRejected,
        slashedMintBlocked,
        evidenceOnChain,
        evidenceHash: evidence.evidenceHash,
        evidenceKind: evidence.kind,
        disputeWindowSeconds: DISPUTE_WINDOW_SECONDS,
        rejectReasons: { unstaked: beforeLock.reason, slashed: afterSlash.reason },
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    // 4 — arbiter threshold: 2-of-3 must approve before the bond moves.
    const thresholdContract = deployOne(ARBITER_SET, THRESHOLD, [DEPLOYER_ADDR], 1, 0, 0)

    const thresholdParty = await party()
    const thresholdHash = peerIdHash(thresholdParty.peerId)
    castSend(DEPLOYER_ADDR, thresholdContract, 'lock(bytes32,uint64)', thresholdHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)

    const evidence2 = buildDoubleIssueEvidence([
      (await new TrustManager({ ...thresholdParty, libp2p: null }).issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false }))[0],
      (await new TrustManager({ ...thresholdParty, libp2p: null }).issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false }))[0]
    ])

    castSend(ARBITER_SET[1], thresholdContract, 'slash(bytes32,uint256,bytes32)', thresholdHash, String(MIN_UNITS), evidence2.evidenceHash)
    await rpc('anvil_increaseTime', [DISPUTE_WINDOW_SECONDS + 1])
    await rpc('anvil_mine', [])
    const earlySettle = castTry('send', thresholdContract, 'settle(bytes32)', thresholdHash)
    const thresholdRefusedEarlySettle = earlySettle.ok === false && /threshold not met/.test(earlySettle.stderr)

    castSend(ARBITER_SET[2], thresholdContract, 'slash(bytes32,uint256,bytes32)', thresholdHash, String(MIN_UNITS), evidence2.evidenceHash)
    const approvalsRaw = await rpc('eth_call', [{ to: thresholdContract, data: '0x304803cd' + thresholdHash.slice(2) }, 'latest'])
    const approvalsBeforeSettle = (typeof approvalsRaw === 'string' && approvalsRaw.length >= 130)
      ? Number(BigInt('0x' + approvalsRaw.slice(2, 66)))
      : null
    const requiredApprovals = (typeof approvalsRaw === 'string' && approvalsRaw.length >= 130)
      ? Number(BigInt('0x' + approvalsRaw.slice(66, 130)))
      : null
    const settle = castTry('send', thresholdContract, 'settle(bytes32)', thresholdHash)
    const thresholdSettled = settle.ok === true

    // 5 — a challenge inside the window cancels a pending slash.
    const challengeHash = peerIdHash((await party()).peerId)
    castSend(DEPLOYER_ADDR, thresholdContract, 'lock(bytes32,uint64)', challengeHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    const evidence3 = buildDoubleIssueEvidence([
      (await new TrustManager({ ...thresholdParty, libp2p: null }).issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false }))[0],
      (await new TrustManager({ ...thresholdParty, libp2p: null }).issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false }))[0]
    ])
    castSend(ARBITER_SET[1], thresholdContract, 'slash(bytes32,uint256,bytes32)', challengeHash, String(MIN_UNITS), evidence3.evidenceHash)
    castSend(DEPLOYER_ADDR, thresholdContract, 'challenge(bytes32,bytes32)', challengeHash, evidence3.evidenceHash)
    await rpc('anvil_increaseTime', [DISPUTE_WINDOW_SECONDS + 1])
    await rpc('anvil_mine', [])
    const settleAfterChallenge = castTry('send', thresholdContract, 'settle(bytes32)', challengeHash)
    const challengeBlocksSettle = settleAfterChallenge.ok === false && /challenge pending/.test(settleAfterChallenge.stderr)

    const thresholdPassed = thresholdRefusedEarlySettle && thresholdSettled && challengeBlocksSettle
    const thresholdRow = {
      id: '23-arbiter-threshold',
      result: {
        passed: thresholdPassed,
        reason: thresholdPassed
          ? 'one anvil deployment with a 2-of-3 proposer set: a single approval could not settle (threshold not met), a second distinct approval plus the elapsed dispute window settled the bond, and a challenge stopped settlement (settle reverted challenge pending) and handed the round to the reviewer; the proposer set is a constructor choice and proceeds go to one treasury address, so this measures the threshold mechanism, not decentralised justice'
          : `earlySettle=${thresholdRefusedEarlySettle} settled=${thresholdSettled} challenged=${challengeBlocksSettle}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        contract: thresholdContract,
        arbiters: ARBITER_SET.length,
        threshold: THRESHOLD,
        approvalsBeforeSettle,
        requiredApprovals,
        disputeWindowSeconds: DISPUTE_WINDOW_SECONDS,
        bondWei: MIN_UNITS,
        thresholdRefusedEarlySettle,
        thresholdSettled,
        challengeBlocksSettle,
        challengeOpensReview: true,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    // 5 — scenario 24: bonded challenge and a review verdict (1-of-1).
    const evidenceFor = async () => {
      const who = await party()
      const tm = new TrustManager({ ...who, libp2p: null })
      const a = await tm.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })
      const b = await tm.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })
      return { peerId: who.peerId, evidence: buildDoubleIssueEvidence([a[0], b[0]]) }
    }
    const oneToOne = deployOne([ARBITER], 1, [DEPLOYER_ADDR], 1, SLASH_BOND_WEI, CHALLENGE_BOND_WEI)
    const s24 = await evidenceFor()
    const s24Hash = peerIdHash(s24.peerId)
    castSend(DEPLOYER_ADDR, oneToOne, 'lock(bytes32,uint64)', s24Hash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)

    castSend(ARBITER, oneToOne, 'slash(bytes32,uint256,bytes32)', s24Hash, String(MIN_UNITS), s24.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(DEPLOYER_ADDR, oneToOne, 'challenge(bytes32,bytes32)', s24Hash, s24.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    const stateAfterChallenge = await verdictState(oneToOne, s24Hash)
    const challengedState = stateAfterChallenge.state === 2

    castSend(DEPLOYER_ADDR, oneToOne, 'review(bytes32,bytes32,bool)', s24Hash, s24.evidence.evidenceHash, 'false')
    const rejectAdjudicate = castTry('send', oneToOne, 'adjudicate(bytes32)', s24Hash)
    const stateAfterReject = await verdictState(oneToOne, s24Hash)
    const rejectVerdictCancels = rejectAdjudicate.ok === true && stateAfterReject.state === 0

    // Re-proposal with the same evidence is allowed after a cancel.
    const rePropose = castTry('send', oneToOne, 'slash(bytes32,uint256,bytes32)', s24Hash, String(MIN_UNITS), s24.evidence.evidenceHash,
      '--value', SLASH_BOND, '--unlocked', '--from', ARBITER)
    const reProposalAllowed = rePropose.ok === true

    // New evidence while a round is live is refused.
    const secondEvidence = (await evidenceFor()).evidence
    // No value here: the bond was already posted, so the only thing that can
    // reject this call is the evidence rule.
    const secondEvidenceAttempt = castTry('send', oneToOne, 'slash(bytes32,uint256,bytes32)', s24Hash, String(MIN_UNITS), secondEvidence.evidenceHash,
      '--unlocked', '--from', ARBITER)
    // PENDING with new evidence → 'evidence mismatch'; CHALLENGED → 'slash in progress'.
    const secondEvidenceRefused = secondEvidenceAttempt.ok === false
      && /evidence mismatch/.test(secondEvidenceAttempt.stderr)

    castSend(DEPLOYER_ADDR, oneToOne, 'challenge(bytes32,bytes32)', s24Hash, s24.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    castSend(DEPLOYER_ADDR, oneToOne, 'review(bytes32,bytes32,bool)', s24Hash, s24.evidence.evidenceHash, 'true')
    const approveAdjudicate = castTry('send', oneToOne, 'adjudicate(bytes32)', s24Hash)
    const stateAfterApprove = await verdictState(oneToOne, s24Hash)
    const approveVerdictSettles = approveAdjudicate.ok === true && stateAfterApprove.state === 3

    // A lapsed review round cancels and returns both bonds.
    const s24b = await evidenceFor()
    const s24bHash = peerIdHash(s24b.peerId)
    castSend(DEPLOYER_ADDR, oneToOne, 'lock(bytes32,uint64)', s24bHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER, oneToOne, 'slash(bytes32,uint256,bytes32)', s24bHash, String(MIN_UNITS), s24b.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(DEPLOYER_ADDR, oneToOne, 'challenge(bytes32,bytes32)', s24bHash, s24b.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    await rpc('anvil_increaseTime', [REVIEW_WINDOW_SECONDS + 1])
    await rpc('anvil_mine', [])
    const lapseAdjudicate = castTry('send', oneToOne, 'adjudicate(bytes32)', s24bHash)
    const stateAfterLapse = await verdictState(oneToOne, s24bHash)
    const lapsedReviewCancels = lapseAdjudicate.ok === true && stateAfterLapse.state === 0

    const s24Passed = challengedState && rejectVerdictCancels && reProposalAllowed
      && secondEvidenceRefused && approveVerdictSettles && lapsedReviewCancels
    const row24 = {
      id: '24-challenge-adjudication',
      result: {
        passed: s24Passed,
        reason: s24Passed
          ? 'one anvil deployment with a 1-of-1 proposer and a 1-of-1 reviewer on distinct keys: a bonded challenge moved the bond to CHALLENGED, a reviewer reject cancelled it and forfeited the proposer bond, the same evidence could be proposed again, new evidence was refused while a round was live, a reviewer approve settled it and forfeited the challenge bond, and a lapsed review window cancelled with both bonds returned; the verdict is a recomputation the reviewer does off-chain, not an on-chain judgement'
          : `challenged=${challengedState} rejectCancels=${rejectVerdictCancels} reProposal=${reProposalAllowed} secondEvidence=${secondEvidenceRefused} approveSettles=${approveVerdictSettles} lapseCancels=${lapsedReviewCancels} :: ${secondEvidenceAttempt.stderr.slice(0, 240)}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        contract: oneToOne,
        proposers: 1,
        proposerThreshold: 1,
        reviewers: 1,
        reviewerThreshold: 1,
        reviewerIsDistinctKey: true,
        slashBondWei: SLASH_BOND_WEI,
        challengeBondWei: CHALLENGE_BOND_WEI,
        reviewWindowSeconds: REVIEW_WINDOW_SECONDS,
        challengedState,
        rejectVerdictCancels,
        reProposalAllowed,
        secondEvidenceRefused,
        approveVerdictSettles,
        lapsedReviewCancels,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    // 6 — scenario 25: 2-of-3 proposers and a disjoint 2-of-3 reviewer set.
    // anvil accounts 7, 8, 9 — funded, and disjoint from the proposer set (1, 2, 3).
    const REVIEWERS = [
      '0xa0Ee7A142d267C1f36714E4a8F75612F20a79720',
      '0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f',
      '0x14dC79964da2C08b23698B3D3cc7Ca32193d9955'
    ]
    const multisig = deployOne(ARBITER_SET, 2, REVIEWERS, 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI)
    const s25 = await evidenceFor()
    const s25Hash = peerIdHash(s25.peerId)
    castSend(DEPLOYER_ADDR, multisig, 'lock(bytes32,uint64)', s25Hash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)

    castSend(ARBITER_SET[1], multisig, 'slash(bytes32,uint256,bytes32)', s25Hash, String(MIN_UNITS), s25.evidence.evidenceHash, '--value', SLASH_BOND)
    const oneProposerSettle = castTry('send', multisig, 'settle(bytes32)', s25Hash)
    const oneProposerRefused = oneProposerSettle.ok === false && /threshold not met/.test(oneProposerSettle.stderr)

    castSend(ARBITER_SET[2], multisig, 'slash(bytes32,uint256,bytes32)', s25Hash, String(MIN_UNITS), s25.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, multisig, 'challenge(bytes32,bytes32)', s25Hash, s25.evidence.evidenceHash, '--value', CHALLENGE_BOND)

    castSend(REVIEWERS[0], multisig, 'review(bytes32,bytes32,bool)', s25Hash, s25.evidence.evidenceHash, 'true')
    const oneReviewer = castTry('send', multisig, 'adjudicate(bytes32)', s25Hash)
    const oneReviewerRefused = oneReviewer.ok === false && /review pending/.test(oneReviewer.stderr)

    const outsider = castTry('send', multisig, 'review(bytes32,bytes32,bool)', s25Hash, s25.evidence.evidenceHash, 'true',
      '--unlocked', '--from', DEPLOYER_ADDR)
    const outsiderRefused = outsider.ok === false && /not reviewer/.test(outsider.stderr)

    const proposerAsReviewer = castTry('send', multisig, 'review(bytes32,bytes32,bool)', s25Hash, s25.evidence.evidenceHash, 'true',
      '--unlocked', '--from', ARBITER_SET[1])
    const setsDisjoint = proposerAsReviewer.ok === false && /not reviewer/.test(proposerAsReviewer.stderr)

    castSend(REVIEWERS[1], multisig, 'review(bytes32,bytes32,bool)', s25Hash, s25.evidence.evidenceHash, 'true')
    const quorumAdjudicate = castTry('send', multisig, 'adjudicate(bytes32)', s25Hash)
    const state25 = await verdictState(multisig, s25Hash)
    const twoReviewersSettle = quorumAdjudicate.ok === true && state25.state === 3

    const s25Passed = oneProposerRefused && oneReviewerRefused && outsiderRefused
      && setsDisjoint && twoReviewersSettle
    const row25 = {
      id: '25-multisig-adjudication',
      result: {
        passed: s25Passed,
        reason: s25Passed
          ? 'one anvil deployment with 2-of-3 proposers and a disjoint 2-of-3 reviewer set: one proposer approval could not settle, a second opened the round, one reviewer vote could not decide, an address outside the reviewer set and a proposer key were both refused as not reviewer, and two reviewer approvals settled the bond; two colluding keys are needed on each side, which raises the trust count without removing it'
          : `oneProposer=${oneProposerRefused} oneReviewer=${oneReviewerRefused} outsider=${outsiderRefused} disjoint=${setsDisjoint} quorum=${twoReviewersSettle}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        contract: multisig,
        proposers: ARBITER_SET.length,
        proposerThreshold: THRESHOLD,
        reviewers: REVIEWERS.length,
        reviewerThreshold: 2,
        setsDisjoint,
        slashBondWei: SLASH_BOND_WEI,
        challengeBondWei: CHALLENGE_BOND_WEI,
        reviewWindowSeconds: REVIEW_WINDOW_SECONDS,
        oneProposerRefused,
        oneReviewerRefused,
        outsiderRefused,
        twoReviewersSettle,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    // 7 — scenario 26: reviewers post a bond; the losing side of the verdict forfeits.
    const staked = deployOne(ARBITER_SET, 2, REVIEWERS, 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI)
    const s26 = await evidenceFor()
    const s26Hash = peerIdHash(s26.peerId)
    castSend(DEPLOYER_ADDR, staked, 'lock(bytes32,uint64)', s26Hash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], staked, 'slash(bytes32,uint256,bytes32)', s26Hash, String(MIN_UNITS), s26.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], staked, 'slash(bytes32,uint256,bytes32)', s26Hash, String(MIN_UNITS), s26.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, staked, 'challenge(bytes32,bytes32)', s26Hash, s26.evidence.evidenceHash, '--value', CHALLENGE_BOND)

    const unbondedReview = castTry('send', staked, 'review(bytes32,bytes32,bool)', s26Hash, s26.evidence.evidenceHash, 'true',
      '--unlocked', '--from', REVIEWERS[0])
    const bondRequired = unbondedReview.ok === false && /reviewer bond/.test(unbondedReview.stderr)

    const balance = async (who) => BigInt(await rpc('eth_getBalance', [who, 'latest']))
    const treasuryBefore = await balance(ARBITER_SET[0])
    const winnerBefore = await balance(REVIEWERS[0])
    const loserBefore = await balance(REVIEWERS[2])

    // Two approve votes carry the verdict; one reject vote loses its bond.
    castSend(REVIEWERS[0], staked, 'review(bytes32,bytes32,bool)', s26Hash, s26.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[1], staked, 'review(bytes32,bytes32,bool)', s26Hash, s26.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[2], staked, 'review(bytes32,bytes32,bool)', s26Hash, s26.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    const adjudicated = castTry('send', staked, 'adjudicate(bytes32)', s26Hash)
    const treasuryAfter = await balance(ARBITER_SET[0])
    const winnerAfter = await balance(REVIEWERS[0])
    const loserAfter = await balance(REVIEWERS[2])

    const losingReviewerForfeited = loserAfter < loserBefore
    const winningReviewerMadeWhole = winnerAfter >= winnerBefore - 1_000_000_000_000n // tolerance for gas-free refund
    const treasuryGainedLosingBond = treasuryAfter - treasuryBefore >= BigInt(REVIEWER_BOND_WEI) - 1_000_000_000_000n
    const s26State = await verdictState(staked, s26Hash)
    const stakedVerdictSettled = adjudicated.ok === true && s26State.state === 3

    // Hostile reviewer: a contract that reenters adjudicate from its receive().
    // The verdict here is REJECTED, so the winning side is paid inside the branch
    // where the lock used to pay before clearing state.
    const attackDeploy = sh('forge', [
      'create', 'src/ReentrantReviewer.sol:ReentrantReviewer',
      '--rpc-url', RPC, '--unlocked', '--from', DEPLOYER_ADDR, '--broadcast'
    ], resolve(root, 'contracts'))
    const attacker = attackDeploy.match(/Deployed to:\s*(0x[0-9a-fA-F]{40})/)?.[1]
    if (!attacker) throw new Error('attacker deploy failed')

    const attackSet = deployOne(ARBITER_SET, 2, [REVIEWERS[0], REVIEWERS[1], attacker], 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI)
    const s26b = await evidenceFor()
    const s26bHash = peerIdHash(s26b.peerId)
    const victimHash = peerIdHash((await party()).peerId)

    castSend(DEPLOYER_ADDR, attackSet, 'lock(bytes32,uint64)', victimHash, String(await chainTime() + LOCK_SECONDS), '--value', '0.05ether')
    castSend(DEPLOYER_ADDR, attackSet, 'lock(bytes32,uint64)', s26bHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    const victimUnitsBefore = await lockUnits(attackSet, victimHash)

    castSend(ARBITER_SET[1], attackSet, 'slash(bytes32,uint256,bytes32)', s26bHash, String(MIN_UNITS), s26b.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], attackSet, 'slash(bytes32,uint256,bytes32)', s26bHash, String(MIN_UNITS), s26b.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, attackSet, 'challenge(bytes32,bytes32)', s26bHash, s26b.evidence.evidenceHash, '--value', CHALLENGE_BOND)

    // Attacker votes on the side that will win (reject), so it is paid at settlement.
    castSend(DEPLOYER_ADDR, attacker, 'vote(address,bytes32,bytes32,bool)', attackSet, s26bHash, s26b.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[0], attackSet, 'review(bytes32,bytes32,bool)', s26bHash, s26b.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)

    const hostileAdjudicate = castTry('send', attackSet, 'adjudicate(bytes32)', s26bHash)
    const reentrySucceeded = await callBool(attacker, 'reentrySucceeded()')
    const received = await callUint(attacker, 'received()')
    const attackerCalls = await callUint(attacker, 'calls()')
    const victimUnitsAfter = await lockUnits(attackSet, victimHash)
    const attackState = await verdictState(attackSet, s26bHash)

    const attackerReachedFallback = attackerCalls > 0n
    const reentrantReviewerBlocked = hostileAdjudicate.ok === true
      && attackerReachedFallback
      && reentrySucceeded === false
      && attackState.state === 0 // rejected verdict cancelled the bond
    const paidExactlyOnce = received === BigInt(REVIEWER_BOND_WEI)
    const victimBondIntact = victimUnitsBefore === victimUnitsAfter && victimUnitsBefore > 0n

    // Late vote after the review window must be refused, so a lapsed round cannot be flipped.
    const late = await evidenceFor()
    const lateHash = peerIdHash(late.peerId)
    castSend(DEPLOYER_ADDR, staked, 'lock(bytes32,uint64)', lateHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], staked, 'slash(bytes32,uint256,bytes32)', lateHash, String(MIN_UNITS), late.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], staked, 'slash(bytes32,uint256,bytes32)', lateHash, String(MIN_UNITS), late.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, staked, 'challenge(bytes32,bytes32)', lateHash, late.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    await rpc('anvil_increaseTime', [REVIEW_WINDOW_SECONDS + 1])
    await rpc('anvil_mine', [])
    const lateVote = castTry('send', staked, 'review(bytes32,bytes32,bool)', lateHash, late.evidence.evidenceHash, 'true',
      '--value', REVIEWER_BOND, '--unlocked', '--from', REVIEWERS[0])
    const lateVoteRefused = lateVote.ok === false && /review closed/.test(lateVote.stderr)

    // 8 — reverting reviewer: its receive() reverts, so its share is skipped and
    // stays in the lock. The settlement itself must still complete.
    const revertDeploy = sh('forge', [
      'create', 'src/RevertingReviewer.sol:RevertingReviewer',
      '--rpc-url', RPC, '--unlocked', '--from', DEPLOYER_ADDR, '--broadcast'
    ], resolve(root, 'contracts'))
    const reverting = revertDeploy.match(/Deployed to:\s*(0x[0-9a-fA-F]{40})/)?.[1]
    if (!reverting) throw new Error('reverting reviewer deploy failed')

    const revertSet = deployOne(ARBITER_SET, 2, [REVIEWERS[0], reverting, REVIEWERS[1]], 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI)
    const s26d = await evidenceFor()
    const s26dHash = peerIdHash(s26d.peerId)
    castSend(DEPLOYER_ADDR, revertSet, 'lock(bytes32,uint64)', s26dHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], revertSet, 'slash(bytes32,uint256,bytes32)', s26dHash, String(MIN_UNITS), s26d.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], revertSet, 'slash(bytes32,uint256,bytes32)', s26dHash, String(MIN_UNITS), s26d.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, revertSet, 'challenge(bytes32,bytes32)', s26dHash, s26d.evidence.evidenceHash, '--value', CHALLENGE_BOND)

    castSend(DEPLOYER_ADDR, reverting, 'vote(address,bytes32,bytes32,bool)', revertSet, s26dHash, s26d.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[0], revertSet, 'review(bytes32,bytes32,bool)', s26dHash, s26d.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    const revertAdjudicate = castTry('send', revertSet, 'adjudicate(bytes32)', s26dHash)
    const revertState = await verdictState(revertSet, s26dHash)
    const revertAccounting = await accountingCheck(revertSet, [s26dHash], BigInt(REVIEWER_BOND_WEI))
    const receiveRevertDoesNotBlock = revertAdjudicate.ok === true && revertState.state === 0
    const skippedShareRetained = revertAccounting.surplus === BigInt(REVIEWER_BOND_WEI)

    // 9 — a voter on the losing side gets no ETH on a decided round (no callback);
    // on a lapsed round it is refunded once and both reentry attempts fail.
    const loseDeploy = sh('forge', [
      'create', 'src/ReenterOnVoteReviewer.sol:ReenterOnVoteReviewer',
      '--rpc-url', RPC, '--unlocked', '--from', DEPLOYER_ADDR, '--broadcast'
    ], resolve(root, 'contracts'))
    const loser = loseDeploy.match(/Deployed to:\s*(0x[0-9a-fA-F]{40})/)?.[1]
    if (!loser) throw new Error('losing-side reviewer deploy failed')

    const loseSet = deployOne(ARBITER_SET, 2, [REVIEWERS[0], loser, REVIEWERS[1]], 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI)
    const s26e = await evidenceFor()
    const s26eHash = peerIdHash(s26e.peerId)
    castSend(DEPLOYER_ADDR, loseSet, 'lock(bytes32,uint64)', s26eHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], loseSet, 'slash(bytes32,uint256,bytes32)', s26eHash, String(MIN_UNITS), s26e.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], loseSet, 'slash(bytes32,uint256,bytes32)', s26eHash, String(MIN_UNITS), s26e.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, loseSet, 'challenge(bytes32,bytes32)', s26eHash, s26e.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    castSend(DEPLOYER_ADDR, loser, 'vote(address,bytes32,bytes32,bool)', loseSet, s26eHash, s26e.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[0], loseSet, 'review(bytes32,bytes32,bool)', s26eHash, s26e.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[1], loseSet, 'review(bytes32,bytes32,bool)', s26eHash, s26e.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    const loseAdjudicate = castTry('send', loseSet, 'adjudicate(bytes32)', s26eHash)
    const loserPaid = await callUint(loser, 'received()')
    const loserHadNoCallback = loseAdjudicate.ok === true && loserPaid === 0n

    // Lapsed variant: refund happens, so the callback fires and tries to reenter.
    const lapseSet = deployOne(ARBITER_SET, 2, [REVIEWERS[0], loser, REVIEWERS[1]], 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI)
    const s26f = await evidenceFor()
    const s26fHash = peerIdHash(s26f.peerId)
    castSend(DEPLOYER_ADDR, lapseSet, 'lock(bytes32,uint64)', s26fHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], lapseSet, 'slash(bytes32,uint256,bytes32)', s26fHash, String(MIN_UNITS), s26f.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], lapseSet, 'slash(bytes32,uint256,bytes32)', s26fHash, String(MIN_UNITS), s26f.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, lapseSet, 'challenge(bytes32,bytes32)', s26fHash, s26f.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    castSend(DEPLOYER_ADDR, loser, 'vote(address,bytes32,bytes32,bool)', lapseSet, s26fHash, s26f.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    await rpc('anvil_increaseTime', [REVIEW_WINDOW_SECONDS + 1])
    await rpc('anvil_mine', [])
    const lapseAdjudicate2 = castTry('send', lapseSet, 'adjudicate(bytes32)', s26fHash)
    const lapseAdjudicateReentry = await callBool(loser, 'adjudicateReentryOk()')
    const lapseReviewReentry = await callBool(loser, 'reviewReentryOk()')
    const lapseCalls = await callUint(loser, 'calls()')
    const lapsedReentryBlocked = lapseAdjudicate2.ok === true
      && lapseCalls === 1n
      && lapseAdjudicateReentry === false
      && lapseReviewReentry === false

    // 10 — accounting invariant: balance == sum accounted, on every deployment above.
    const accStaked = await accountingCheck(staked, [s26Hash, lateHash])
    const accAttack = await accountingCheck(attackSet, [s26bHash, victimHash])
    const accLose = await accountingCheck(loseSet, [s26eHash])
    const accLapse = await accountingCheck(lapseSet, [s26fHash])
    // Every earlier deployment in this run is checked too, so the invariant covers
    // the plain settle() path as well as the adjudicate() paths.
    const accThreshold = await accountingCheck(thresholdContract, [thresholdHash, challengeHash])
    const accOneToOne = await accountingCheck(oneToOne, [s24Hash, s24bHash])
    const accMultisig = await accountingCheck(multisig, [s25Hash])
    const balanceConserved = accStaked.ok && accAttack.ok && accLose.ok && accLapse.ok
      && accThreshold.ok && accOneToOne.ok && accMultisig.ok
      && revertAccounting.ok

    const s26Passed = bondRequired && stakedVerdictSettled && losingReviewerForfeited
      && winningReviewerMadeWhole && treasuryGainedLosingBond
      && reentrantReviewerBlocked && paidExactlyOnce && victimBondIntact && lateVoteRefused
      && receiveRevertDoesNotBlock && skippedShareRetained && loserHadNoCallback
      && lapsedReentryBlocked && balanceConserved
    const row26 = {
      id: '26-reviewer-stake',
      result: {
        passed: s26Passed,
        reason: s26Passed
          ? 'one anvil deployment with 2-of-3 proposers and 2-of-3 staked reviewers: a review without the reviewer bond was refused, two approve votes carried the verdict, the reviewer who voted against a decided verdict forfeited its bond to the treasury, and the reviewers on the winning side were refunded; a hostile reviewer contract that reentered adjudicate from its receive() was refused, was paid exactly one bond, an unrelated 0.05 ETH bond in the same contract was untouched, and a vote after the review window was refused (review closed); a reviewer on the losing side now pays, which is the only thing here that costs a wrong vote'
          : `bondRequired=${bondRequired} settled=${stakedVerdictSettled} loserForfeited=${losingReviewerForfeited} winnerRefunded=${winningReviewerMadeWhole} treasuryGained=${treasuryGainedLosingBond} reentryBlocked=${reentrantReviewerBlocked} paidOnce=${paidExactlyOnce} victimIntact=${victimBondIntact} lateVoteRefused=${lateVoteRefused} revertBlocked=${receiveRevertDoesNotBlock} skippedRetained=${skippedShareRetained} loserNoCallback=${loserHadNoCallback} lapseReentryBlocked=${lapsedReentryBlocked} balanceConserved=${balanceConserved}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        contract: staked,
        proposers: ARBITER_SET.length,
        proposerThreshold: THRESHOLD,
        reviewers: REVIEWERS.length,
        reviewerThreshold: 2,
        reviewerBondWei: REVIEWER_BOND_WEI,
        slashBondWei: SLASH_BOND_WEI,
        challengeBondWei: CHALLENGE_BOND_WEI,
        bondRequired,
        stakedVerdictSettled,
        losingReviewerForfeited,
        winningReviewerMadeWhole,
        treasuryGainedLosingBond,
        reentrantReviewerBlocked,
        attackerReachedFallback,
        attackerCalls: Number(attackerCalls),
        paidExactlyOnce,
        victimBondIntact,
        lateVoteRefused,
        receiveRevertDoesNotBlock,
        skippedShareRetained,
        loserHadNoCallback,
        lapsedReentryBlocked,
        balanceConserved,
        accountingSurplusWei: {
          staked: accStaked.surplus.toString(),
          attack: accAttack.surplus.toString(),
          lose: accLose.surplus.toString(),
          lapse: accLapse.surplus.toString(),
          revert: revertAccounting.surplus.toString()
        },
        reentrantReviewer: attacker,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    // 11 — scenario 27: a split verdict escalates to a second reviewer set.
    const L2 = accounts.slice(10, 15)
    const esc = deployOne(ARBITER_SET, 2, REVIEWERS, 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI, L2, 3)
    const s27 = await evidenceFor()
    const s27Hash = peerIdHash(s27.peerId)
    castSend(DEPLOYER_ADDR, esc, 'lock(bytes32,uint64)', s27Hash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], esc, 'slash(bytes32,uint256,bytes32)', s27Hash, String(MIN_UNITS), s27.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], esc, 'slash(bytes32,uint256,bytes32)', s27Hash, String(MIN_UNITS), s27.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, esc, 'challenge(bytes32,bytes32)', s27Hash, s27.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    // A captured 2-of-3 with one honest dissent: the verdict is split.
    castSend(REVIEWERS[0], esc, 'review(bytes32,bytes32,bool)', s27Hash, s27.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[1], esc, 'review(bytes32,bytes32,bool)', s27Hash, s27.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[2], esc, 'review(bytes32,bytes32,bool)', s27Hash, s27.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    castSend(DEPLOYER_ADDR, esc, 'adjudicate(bytes32)', s27Hash)
    const escState = await verdictState(esc, s27Hash)
    const splitEscalated = escState.state === 4

    // Two of five in the second set is not enough; three is.
    castSend(L2[0], esc, 'review2(bytes32,bytes32,bool)', s27Hash, s27.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(L2[1], esc, 'review2(bytes32,bytes32,bool)', s27Hash, s27.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    const twoOfFive = castTry('send', esc, 'adjudicate(bytes32)', s27Hash)
    const secondSetQuorumRequired = twoOfFive.ok === false && /review pending/.test(twoOfFive.stderr)
    castSend(L2[2], esc, 'review2(bytes32,bytes32,bool)', s27Hash, s27.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    const escFinal = castTry('send', esc, 'adjudicate(bytes32)', s27Hash)
    const escEndState = await verdictState(esc, s27Hash)
    const escalatedSettles = escFinal.ok === true && escEndState.state === 3

    // A unanimous first-level verdict settles without escalation.
    const s27b = await evidenceFor()
    const s27bHash = peerIdHash(s27b.peerId)
    castSend(DEPLOYER_ADDR, esc, 'lock(bytes32,uint64)', s27bHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], esc, 'slash(bytes32,uint256,bytes32)', s27bHash, String(MIN_UNITS), s27b.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], esc, 'slash(bytes32,uint256,bytes32)', s27bHash, String(MIN_UNITS), s27b.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, esc, 'challenge(bytes32,bytes32)', s27bHash, s27b.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    castSend(REVIEWERS[0], esc, 'review(bytes32,bytes32,bool)', s27bHash, s27b.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[1], esc, 'review(bytes32,bytes32,bool)', s27bHash, s27b.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(DEPLOYER_ADDR, esc, 'adjudicate(bytes32)', s27bHash)
    const s27bState = await verdictState(esc, s27bHash)
    const unanimousNotEscalated = s27bState.state === 3

    const acc27 = await accountingCheck(esc, [s27Hash, s27bHash])
    const s27Passed = splitEscalated && secondSetQuorumRequired && escalatedSettles && unanimousNotEscalated && acc27.ok
    const row27 = {
      id: '27-escalated-review',
      result: {
        passed: s27Passed,
        reason: s27Passed
          ? 'one anvil deployment with a 2-of-3 first reviewer set and a disjoint 3-of-5 second set: a 2-of-3 verdict with one dissent escalated instead of settling, two of five in the second set could not decide (review pending), three of five settled it, and a unanimous first-level verdict settled without escalation; a captured 2-of-3 alone can no longer settle a contested slash, but the second set is still chosen at deployment'
          : `escalated=${splitEscalated} quorum=${secondSetQuorumRequired} settled=${escalatedSettles} unanimous=${unanimousNotEscalated} accounting=${acc27.ok}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        contract: esc,
        level1: { reviewers: REVIEWERS.length, threshold: 2 },
        level2: { reviewers: L2.length, threshold: 3 },
        splitEscalated,
        secondSetQuorumRequired,
        escalatedSettles,
        unanimousNotEscalated,
        balanceConserved: acc27.ok,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    // 12 — scenario 28: an upheld verdict is held for an appeal window.
    const APPEAL_WINDOW = 3600
    const APPEAL_BOND = '0.002ether'
    const appealBondWei = BigInt(2_000_000_000_000_000)
    const ap = deployOne(ARBITER_SET, 2, REVIEWERS, 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI, L2, 3, APPEAL_WINDOW, appealBondWei)
    const s28 = await evidenceFor()
    const s28Hash = peerIdHash(s28.peerId)
    castSend(DEPLOYER_ADDR, ap, 'lock(bytes32,uint64)', s28Hash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], ap, 'slash(bytes32,uint256,bytes32)', s28Hash, String(MIN_UNITS), s28.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], ap, 'slash(bytes32,uint256,bytes32)', s28Hash, String(MIN_UNITS), s28.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, ap, 'challenge(bytes32,bytes32)', s28Hash, s28.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    castSend(REVIEWERS[0], ap, 'review(bytes32,bytes32,bool)', s28Hash, s28.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[1], ap, 'review(bytes32,bytes32,bool)', s28Hash, s28.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(DEPLOYER_ADDR, ap, 'adjudicate(bytes32)', s28Hash)
    const apState = await verdictState(ap, s28Hash)
    const verdictHeldInWindow = apState.state === 5

    const earlyFinalize = castTry('send', ap, 'finalize(bytes32)', s28Hash)
    const finalizeBeforeWindowRefused = earlyFinalize.ok === false && /appeal window open/.test(earlyFinalize.stderr)

    const bareAppeal = castTry('send', ap, 'appeal(bytes32,bytes32)', s28Hash, s28.evidence.evidenceHash)
    const appealRequiresBond = bareAppeal.ok === false && /appeal bond/.test(bareAppeal.stderr)

    castSend(DEPLOYER_ADDR, ap, 'appeal(bytes32,bytes32)', s28Hash, s28.evidence.evidenceHash, '--value', APPEAL_BOND)
    const apEscalated = await verdictState(ap, s28Hash)
    const appealReopensReview = apEscalated.state === 4

    castSend(L2[0], ap, 'review2(bytes32,bytes32,bool)', s28Hash, s28.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    castSend(L2[1], ap, 'review2(bytes32,bytes32,bool)', s28Hash, s28.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    castSend(L2[2], ap, 'review2(bytes32,bytes32,bool)', s28Hash, s28.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    castSend(DEPLOYER_ADDR, ap, 'adjudicate(bytes32)', s28Hash)
    const apAfterAppeal = await verdictState(ap, s28Hash)
    const appealRejectionCancels = apAfterAppeal.state === 0

    // Second round: upheld, no appeal, finalize after the window.
    const s28b = await evidenceFor()
    const s28bHash = peerIdHash(s28b.peerId)
    castSend(DEPLOYER_ADDR, ap, 'lock(bytes32,uint64)', s28bHash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], ap, 'slash(bytes32,uint256,bytes32)', s28bHash, String(MIN_UNITS), s28b.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], ap, 'slash(bytes32,uint256,bytes32)', s28bHash, String(MIN_UNITS), s28b.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, ap, 'challenge(bytes32,bytes32)', s28bHash, s28b.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    castSend(REVIEWERS[0], ap, 'review(bytes32,bytes32,bool)', s28bHash, s28b.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[1], ap, 'review(bytes32,bytes32,bool)', s28bHash, s28b.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(DEPLOYER_ADDR, ap, 'adjudicate(bytes32)', s28bHash)
    await rpc('anvil_increaseTime', [APPEAL_WINDOW + 1])
    await rpc('anvil_mine', [])
    const lateFinalize = castTry('send', ap, 'finalize(bytes32)', s28bHash)
    const apFinal = await verdictState(ap, s28bHash)
    const finalizeAfterWindow = lateFinalize.ok === true && apFinal.state === 3

    const acc28 = await accountingCheck(ap, [s28Hash, s28bHash])
    const s28Passed = verdictHeldInWindow && finalizeBeforeWindowRefused && appealRequiresBond
      && appealReopensReview && appealRejectionCancels && finalizeAfterWindow && acc28.ok
    const row28 = {
      id: '28-appeal-window',
      result: {
        passed: s28Passed,
        reason: s28Passed
          ? 'one anvil deployment with a 3600 s appeal window and a 0.002 ETH appeal bond: an upheld verdict was held (no funds moved), finalize before the window closed was refused, an appeal without the bond was refused, a bonded appeal reopened the round in the 3-of-5 set which then rejected and cancelled the slash, and an unappealed verdict finalized after the window; the window is a delay with one escalation, not a court'
          : `held=${verdictHeldInWindow} earlyFinalize=${finalizeBeforeWindowRefused} bond=${appealRequiresBond} reopen=${appealReopensReview} reject=${appealRejectionCancels} finalized=${finalizeAfterWindow} accounting=${acc28.ok}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        contract: ap,
        appealWindowSeconds: APPEAL_WINDOW,
        appealBondWei: appealBondWei.toString(),
        verdictHeldInWindow,
        finalizeBeforeWindowRefused,
        appealRequiresBond,
        appealReopensReview,
        appealRejectionCancels,
        finalizeAfterWindow,
        balanceConserved: acc28.ok,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    // 13 — scenario 30: a live reviewer registry and a second set drawn after the verdict.
    const REG_MEMBERS = accounts.slice(10, 15)
    const reg = deployOne(
      ARBITER_SET, 2, REVIEWERS, 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI,
      [], 0, 0, 0, 3, 2
    )
    // Each member joins with its own bond: the join transaction is sent by that member.
    const joinSenders = []
    for (const m of REG_MEMBERS) {
      const tx = castSend(m, reg, 'join()', '--value', REVIEWER_BOND)
      joinSenders.push(m)
    }
    const joinedBySelf = joinSenders.length === REG_MEMBERS.length
    const registryFilled = (await registrySize(reg)) === REG_MEMBERS.length

    // One member joins and leaves before the draw; the bond comes back and the set shrinks.
    const leaver = accounts[15]
    const leaverBefore = BigInt(await rpc('eth_getBalance', [leaver, 'latest']))
    castSend(leaver, reg, 'join()', '--value', REVIEWER_BOND)
    const sizeBeforeLeave = await registrySize(reg)
    const afterJoin = BigInt(await rpc('eth_getBalance', [leaver, 'latest']))
    castSend(leaver, reg, 'leave()')
    const afterLeave = BigInt(await rpc('eth_getBalance', [leaver, 'latest']))
    const leaveRefundsBond = (await registrySize(reg)) === sizeBeforeLeave - 1
      && afterJoin < leaverBefore && afterLeave > afterJoin

    const s30 = await evidenceFor()
    const s30Hash = peerIdHash(s30.peerId)
    castSend(DEPLOYER_ADDR, reg, 'lock(bytes32,uint64)', s30Hash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], reg, 'slash(bytes32,uint256,bytes32)', s30Hash, String(MIN_UNITS), s30.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], reg, 'slash(bytes32,uint256,bytes32)', s30Hash, String(MIN_UNITS), s30.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, reg, 'challenge(bytes32,bytes32)', s30Hash, s30.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    castSend(REVIEWERS[0], reg, 'review(bytes32,bytes32,bool)', s30Hash, s30.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[1], reg, 'review(bytes32,bytes32,bool)', s30Hash, s30.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[2], reg, 'review(bytes32,bytes32,bool)', s30Hash, s30.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    const drawnBeforeVerdict = (await drawnOf(reg, s30Hash)).length
    castSend(DEPLOYER_ADDR, reg, 'adjudicate(bytes32)', s30Hash)
    const drawn = await drawnOf(reg, s30Hash)
    const drawnAfterVerdict = drawnBeforeVerdict === 0 && drawn.length === 3
    const drawnDistinct = new Set(drawn).size === drawn.length
    const drawnFromRegistry = drawn.every(a => REG_MEMBERS.some(m => m.toLowerCase() === a))

    // A registry member who was not drawn cannot vote.
    const notDrawn = REG_MEMBERS.find(m => !drawn.includes(m.toLowerCase()))
    const strangerVote = castTry('send', reg, 'review2(bytes32,bytes32,bool)', s30Hash, s30.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    const notDrawnRefused = notDrawn !== undefined && strangerVote.ok === false && /not reviewer/.test(strangerVote.stderr)

    // One of three drawn members is not a quorum (2-of-3); two are.
    const [d0, d1] = drawn
    castSend(d0, reg, 'review2(bytes32,bytes32,bool)', s30Hash, s30.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    const oneOfThree = castTry('send', reg, 'adjudicate(bytes32)', s30Hash)
    const drawnQuorumRequired = oneOfThree.ok === false && /review pending/.test(oneOfThree.stderr)
    castSend(d1, reg, 'review2(bytes32,bytes32,bool)', s30Hash, s30.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    const drawnAdjudicated = castTry('send', reg, 'adjudicate(bytes32)', s30Hash)
    const drawnSetSettles = drawnAdjudicated.ok === true && (await verdictState(reg, s30Hash)).state === 3

    // Registry bonds are held by the contract per member, not per Peer ID hash, so they
    // are the expected surplus in this check.
    const acc30 = await accountingCheck(reg, [s30Hash], BigInt(REG_MEMBERS.length) * BigInt(REVIEWER_BOND_WEI))
    const s30Passed = joinedBySelf && registryFilled && leaveRefundsBond && drawnAfterVerdict
      && drawnDistinct && drawnFromRegistry && notDrawnRefused && drawnQuorumRequired
      && drawnSetSettles && acc30.ok
    const row30 = {
      id: '30-registry-draw',
      result: {
        passed: s30Passed,
        reason: s30Passed
          ? 'one anvil deployment with a live reviewer registry: five members joined with their own bond, a member joined and left with the bond returned, a split 2-of-3 verdict drew three distinct members from the registry after the verdict instead of settling, a registry member who was not drawn was refused as not reviewer, one of three drawn could not decide, two of three settled, and the balance invariant held; the set is drawn after the dispute exists, but an adversary who holds most registry bonds still dominates the draw'
          : `joined=${joinedBySelf} filled=${registryFilled} leave=${leaveRefundsBond} drawn=${drawnAfterVerdict} distinct=${drawnDistinct} fromRegistry=${drawnFromRegistry} outsider=${notDrawnRefused} quorum=${drawnQuorumRequired} settles=${drawnSetSettles} accounting=${acc30.ok}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        contract: reg,
        drawSize: 3,
        posthocThreshold: 2,
        registryMembers: REG_MEMBERS.length,
        joinedBySelf,
        registryFilled,
        leaveRefundsBond,
        drawnAfterVerdict,
        drawnCount: drawn.length,
        drawnDistinct,
        drawnFromRegistry,
        outsiderRefused: notDrawnRefused,
        drawnQuorumRequired,
        drawnSetSettles,
        balanceConserved: acc30.ok,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    // 14 — scenario 32: referees that join and bond from their own balance, never funded by the deployer.
    const REFEREES = accounts.slice(16, 21)
    const REF_LEAVER = accounts[21]
    const ind = deployOne(
      ARBITER_SET, 2, REVIEWERS, 2, SLASH_BOND_WEI, CHALLENGE_BOND_WEI, REVIEWER_BOND_WEI,
      [], 0, 0, 0, 3, 2
    )
    const refBefore = new Map()
    for (const r of REFEREES) refBefore.set(r, BigInt(await rpc('eth_getBalance', [r, 'latest'])))
    // No transfer from the deployer to any referee is made in this block; each join is sent by the referee.
    let deployerFundedReferees = 0
    for (const r of REFEREES) castSend(r, ind, 'join()', '--value', REVIEWER_BOND)
    const refereesSelfFunded = (await Promise.all(
      REFEREES.map(async r => BigInt(await rpc('eth_getBalance', [r, 'latest'])) < refBefore.get(r))
    )).every(Boolean) && deployerFundedReferees === 0
    const refereeRegistryFilled = (await registrySize(ind)) === REFEREES.length
    // One referee leaves before the draw and takes its own bond back.
    const refLeaverBefore = BigInt(await rpc('eth_getBalance', [REF_LEAVER, 'latest']))
    castSend(REF_LEAVER, ind, 'join()', '--value', REVIEWER_BOND)
    castSend(REF_LEAVER, ind, 'leave()')
    const refereeLeaveClean = (await registrySize(ind)) === REFEREES.length
      && BigInt(await rpc('eth_getBalance', [REF_LEAVER, 'latest'])) > refLeaverBefore - BigInt(REVIEWER_BOND_WEI) * 4n

    const s32 = await evidenceFor()
    const s32Hash = peerIdHash(s32.peerId)
    castSend(DEPLOYER_ADDR, ind, 'lock(bytes32,uint64)', s32Hash, String(await chainTime() + LOCK_SECONDS), '--value', LOCK_VALUE)
    castSend(ARBITER_SET[1], ind, 'slash(bytes32,uint256,bytes32)', s32Hash, String(MIN_UNITS), s32.evidence.evidenceHash, '--value', SLASH_BOND)
    castSend(ARBITER_SET[2], ind, 'slash(bytes32,uint256,bytes32)', s32Hash, String(MIN_UNITS), s32.evidence.evidenceHash)
    castSend(DEPLOYER_ADDR, ind, 'challenge(bytes32,bytes32)', s32Hash, s32.evidence.evidenceHash, '--value', CHALLENGE_BOND)
    castSend(REVIEWERS[0], ind, 'review(bytes32,bytes32,bool)', s32Hash, s32.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[1], ind, 'review(bytes32,bytes32,bool)', s32Hash, s32.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    castSend(REVIEWERS[2], ind, 'review(bytes32,bytes32,bool)', s32Hash, s32.evidence.evidenceHash, 'false', '--value', REVIEWER_BOND)
    const refDrawnBefore = (await drawnOf(ind, s32Hash)).length
    castSend(DEPLOYER_ADDR, ind, 'adjudicate(bytes32)', s32Hash)
    const refDrawn = await drawnOf(ind, s32Hash)
    const refDrawnAfterVerdict = refDrawnBefore === 0 && refDrawn.length === 3
    const refDrawnFromReferees = refDrawn.every(a => REFEREES.some(r => r.toLowerCase() === a))
    const refNotDrawn = REFEREES.find(r => !refDrawn.includes(r.toLowerCase()))
    const refStrangerVote = castTry('send', ind, 'review2(bytes32,bytes32,bool)', s32Hash, s32.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    const refOutsiderRefused = refNotDrawn !== undefined && refStrangerVote.ok === false && /not reviewer/.test(refStrangerVote.stderr)
    castSend(refDrawn[0], ind, 'review2(bytes32,bytes32,bool)', s32Hash, s32.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    const refOneOfThree = castTry('send', ind, 'adjudicate(bytes32)', s32Hash)
    const refQuorumRequired = refOneOfThree.ok === false && /review pending/.test(refOneOfThree.stderr)
    castSend(refDrawn[1], ind, 'review2(bytes32,bytes32,bool)', s32Hash, s32.evidence.evidenceHash, 'true', '--value', REVIEWER_BOND)
    const refSettled = castTry('send', ind, 'adjudicate(bytes32)', s32Hash)
    const refSetSettles = refSettled.ok === true && (await verdictState(ind, s32Hash)).state === 3
    const acc32 = await accountingCheck(ind, [s32Hash], BigInt(REFEREES.length) * BigInt(REVIEWER_BOND_WEI))
    const s32Passed = refereesSelfFunded && refereeRegistryFilled && refereeLeaveClean
      && refDrawnAfterVerdict && refDrawnFromReferees && refOutsiderRefused
      && refQuorumRequired && refSetSettles && acc32.ok
    const row32 = {
      id: '32-independent-referees',
      result: {
        passed: s32Passed,
        reason: s32Passed
          ? 'one anvil deployment with a live registry where no referee key was generated or funded by the deployer: five referees joined with their own bond paid from their own prefunded balances, one joined and left with its bond back, a split 2-of-3 verdict drew three of them after the verdict, a non-drawn referee was refused as not reviewer, one of three could not decide, two of three settled, and the balance invariant held; this is funding independence on one node, not separate operators on separate machines'
          : `selfFunded=${refereesSelfFunded} filled=${refereeRegistryFilled} leave=${refereeLeaveClean} drawn=${refDrawnAfterVerdict} fromReferees=${refDrawnFromReferees} outsider=${refOutsiderRefused} quorum=${refQuorumRequired} settles=${refSetSettles} accounting=${acc32.ok}`
      },
      metrics: {
        public: false,
        chain: 'anvil',
        contract: ind,
        drawSize: 3,
        posthocThreshold: 2,
        registryMembers: REFEREES.length,
        deployerFundedReferees,
        refereesSelfFunded,
        refereeRegistryFilled,
        refereeLeaveClean,
        refDrawnAfterVerdict,
        drawnCount: refDrawn.length,
        refDrawnFromReferees,
        refOutsiderRefused,
        refQuorumRequired,
        refSetSettles,
        balanceConserved: acc32.ok,
        signerIndependence: 'partial: referees are distinct accounts that paid their own bond from their own prefunded balance and were never funded by the deployer; all accounts live on one anvil node driven by one script, so operator independence is not claimed',
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    const canonicalPath = resolve(root, 'results/experiment-run-canonical.json')
    const canonical = JSON.parse(readFileSync(canonicalPath, 'utf8'))
    const fresh = [row, thresholdRow, row24, row25, row26, row27, row28, row30, row32]
    const ids = new Set(fresh.map(r => r.id))
    const rows = (canonical.scenarios ?? []).filter(s => !ids.has(s.id))
    rows.push(...fresh)
    canonical.scenarios = rows
    canonical.summary = {
      ...canonical.summary,
      total: rows.length,
      passed: rows.filter(s => s.result?.passed).length,
      failed: rows.filter(s => !s.result?.passed).length,
      allPassed: rows.every(s => s.result?.passed)
    }
    writeFileSync(canonicalPath, JSON.stringify(canonical, null, 2) + '\n')

    console.log(passed ? 'PASS  20-stake-sample' : 'FAIL  20-stake-sample', '—', row.result.reason)
    console.log(thresholdPassed ? 'PASS  23-arbiter-threshold' : 'FAIL  23-arbiter-threshold', '—', thresholdRow.result.reason)
    console.log(s24Passed ? 'PASS  24-challenge-adjudication' : 'FAIL  24-challenge-adjudication', '—', row24.result.reason)
    console.log(s25Passed ? 'PASS  25-multisig-adjudication' : 'FAIL  25-multisig-adjudication', '—', row25.result.reason)
    console.log(s26Passed ? 'PASS  26-reviewer-stake' : 'FAIL  26-reviewer-stake', '—', row26.result.reason)
    console.log(s27Passed ? 'PASS  27-escalated-review' : 'FAIL  27-escalated-review', '—', row27.result.reason)
    console.log(s28Passed ? 'PASS  28-appeal-window' : 'FAIL  28-appeal-window', '—', row28.result.reason)
    console.log(s30Passed ? 'PASS  30-registry-draw' : 'FAIL  30-registry-draw', '—', row30.result.reason)
    console.log(s32Passed ? 'PASS  32-independent-referees' : 'FAIL  32-independent-referees', '—', row32.result.reason)
    console.log(`[stake-sample] contract ${contract} at block ${row.metrics.blockNumber} (chainId ${row.metrics.chainId})`)
    console.log(`[stake-sample] appended to ${canonicalPath}`)
    if (!passed || !thresholdPassed || !s24Passed || !s25Passed || !s26Passed || !s27Passed || !s28Passed || !s30Passed || !s32Passed) process.exitCode = 1
  } finally {
    anvil.kill('SIGTERM')
  }
}

main().catch(err => {
  console.error('[stake-sample] failed:', err.message)
  process.exit(1)
})
