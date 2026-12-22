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
      '--constructor-args', ARBITER, String(DISPUTE_WINDOW_SECONDS)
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

    const canonicalPath = resolve(root, 'results/experiment-run-canonical.json')
    const canonical = JSON.parse(readFileSync(canonicalPath, 'utf8'))
    const rows = (canonical.scenarios ?? []).filter(s => s.id !== row.id)
    rows.push(row)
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
    console.log(`[stake-sample] contract ${contract} at block ${row.metrics.blockNumber} (chainId ${row.metrics.chainId})`)
    console.log(`[stake-sample] appended to ${canonicalPath}`)
    if (!passed) process.exitCode = 1
  } finally {
    anvil.kill('SIGTERM')
  }
}

main().catch(err => {
  console.error('[stake-sample] failed:', err.message)
  process.exit(1)
})
