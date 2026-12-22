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
  const out = spawnSync('cast', [...args, '--rpc-url', RPC, '--json'], {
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

const chainTime = async () => {
  const block = await rpc('eth_getBlockByNumber', ['latest', false])
  return Number(BigInt(block.timestamp))
}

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
  const anvil = spawn('anvil', ['--port', '8555', '--silent'], {
    env: { ...process.env, PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}` },
    stdio: 'ignore'
  })

  try {
    await waitForRpc()

    // Deploy once.
    const deployed = sh('forge', [
      'create', 'src/StakeLock.sol:StakeLock',
      '--rpc-url', RPC, '--unlocked', '--from', DEPLOYER_ADDR, '--broadcast',
      '--constructor-args', `[${ARBITER}]`, '1', String(DISPUTE_WINDOW_SECONDS)
    ], resolve(root, 'contracts'))
    const contract = deployed.match(/Deployed to:\s*(0x[0-9a-fA-F]{40})/)?.[1]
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
    const thresholdDeploy = sh('forge', [
      'create', 'src/StakeLock.sol:StakeLock',
      '--rpc-url', RPC, '--unlocked', '--from', DEPLOYER_ADDR, '--broadcast',
      '--constructor-args', `[${ARBITER_SET.join(',')}]`, String(THRESHOLD), String(DISPUTE_WINDOW_SECONDS)
    ], resolve(root, 'contracts'))
    const thresholdContract = thresholdDeploy.match(/Deployed to:\s*(0x[0-9a-fA-F]{40})/)?.[1]
    if (!thresholdContract) throw new Error('threshold contract deploy failed')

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
    const earlySettle = castTry('send', thresholdContract, 'settle(bytes32)', thresholdHash, '--unlocked', '--from', DEPLOYER_ADDR)
    const thresholdRefusedEarlySettle = earlySettle.ok === false && /threshold not met/.test(earlySettle.stderr)

    castSend(ARBITER_SET[2], thresholdContract, 'slash(bytes32,uint256,bytes32)', thresholdHash, String(MIN_UNITS), evidence2.evidenceHash)
    const approvalsRaw = await rpc('eth_call', [{ to: thresholdContract, data: '0x304803cd' + thresholdHash.slice(2) }, 'latest'])
    const approvalsBeforeSettle = (typeof approvalsRaw === 'string' && approvalsRaw.length >= 130)
      ? Number(BigInt('0x' + approvalsRaw.slice(2, 66)))
      : null
    const requiredApprovals = (typeof approvalsRaw === 'string' && approvalsRaw.length >= 130)
      ? Number(BigInt('0x' + approvalsRaw.slice(66, 130)))
      : null
    const settle = castTry('send', thresholdContract, 'settle(bytes32)', thresholdHash, '--unlocked', '--from', DEPLOYER_ADDR)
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
    const settleAfterChallenge = castTry('send', thresholdContract, 'settle(bytes32)', challengeHash, '--unlocked', '--from', DEPLOYER_ADDR)
    const challengeCancelled = settleAfterChallenge.ok === false && /no pending slash/.test(settleAfterChallenge.stderr)

    const thresholdPassed = thresholdRefusedEarlySettle && thresholdSettled && challengeCancelled
    const thresholdRow = {
      id: '23-arbiter-threshold',
      result: {
        passed: thresholdPassed,
        reason: thresholdPassed
          ? 'one anvil deployment with a 2-of-3 arbiter set: a single approval could not settle (threshold not met), a second distinct arbiter approval plus the elapsed dispute window settled the bond, and a challenge inside the window cancelled a pending slash so settle reverted; the arbiter set is a constructor choice and the proceeds go to one treasury address, so this measures the threshold mechanism, not decentralised justice'
          : `earlySettle=${thresholdRefusedEarlySettle} settled=${thresholdSettled} challenged=${challengeCancelled}`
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
        challengeCancelled,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }

    const canonicalPath = resolve(root, 'results/experiment-run-canonical.json')
    const canonical = JSON.parse(readFileSync(canonicalPath, 'utf8'))
    const rows = (canonical.scenarios ?? []).filter(s => s.id !== row.id && s.id !== thresholdRow.id)
    rows.push(row)
    rows.push(thresholdRow)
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
    console.log(`[stake-sample] contract ${contract} at block ${row.metrics.blockNumber} (chainId ${row.metrics.chainId})`)
    console.log(`[stake-sample] appended to ${canonicalPath}`)
    if (!passed || !thresholdPassed) process.exitCode = 1
  } finally {
    anvil.kill('SIGTERM')
  }
}

main().catch(err => {
  console.error('[stake-sample] failed:', err.message)
  process.exit(1)
})
