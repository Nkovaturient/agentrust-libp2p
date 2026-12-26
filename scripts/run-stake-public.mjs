/**
 * Scenario 22 — one measured stake sample on Base Sepolia.
 *
 * Reads the RPC and a funded key from the environment only. Nothing is written
 * to disk, logged, or committed: the script prints addresses, hashes, and
 * booleans, never the key or the RPC credentials.
 *
 * Env:
 *   BASE_SEPOLIA_RPC   default https://sepolia.base.org (https required unless
 *                      STAKE_ALLOW_LOCAL_RPC=1, which is recorded as a fork)
 *   STAKE_DEPLOYER_PK  required, 0x-prefixed hex, funded with testnet ETH
 *   STAKE_ARBITER_ADDR optional; defaults to the deployer (recorded as such)
 *   STAKE_CONFIRMATIONS optional, default 2
 *
 * Needs foundry only to build the contract (`forge build`); the chain work is
 * done in-process with viem so the key never appears in a process list.
 *
 * Usage: npm run experiment:stake:public
 * Writes one row `22-stake-public-sample` to results/experiment-run-canonical.json.
 */

import { execFileSync } from 'child_process'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'
import { createStakePolicy, STAKE_REASONS } from '@agentrust/trust/stake'
import { buildDoubleIssueEvidence } from '@agentrust/trust/stakeEvidence'
import { evmStakeSnapshot, peerIdHash } from '../packages/experiments/lib/evmStake.js'

import { createPublicClient, createWalletClient, http, parseEther, formatEther } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXPECTED_CHAIN_ID = baseSepolia.id // 84532
const BOND = parseEther('0.001')
const LOCK_SECONDS = 3600
const DISPUTE_WINDOW_SECONDS = 86400
const REVIEW_WINDOW_SECONDS = 3600

function env (name, fallback) {
  if (process.env[name] && process.env[name] !== '') return process.env[name]
  // Optional .env in the repo root. Names are documented; values are never printed.
  const envPath = resolve(root, '.env')
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, 'utf8').split('\n')) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
      if (match && match[1] === name) return match[2].replace(/^["']|["']$/g, '')
    }
  }
  return fallback
}

function requireEnv (name) {
  const value = env(name)
  if (!value) {
    console.error(`[stake-public] missing ${name}. Set it in the environment or in .env (gitignored).`)
    process.exit(2)
  }
  return value
}

function artifact () {
  const out = resolve(root, 'contracts/out/StakeLock.sol/StakeLock.json')
  if (!existsSync(out)) {
    execFileSync('forge', ['build'], {
      cwd: resolve(root, 'contracts'),
      env: { ...process.env, PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}` },
      stdio: 'inherit'
    })
  }
  const json = JSON.parse(readFileSync(out, 'utf8'))
  return { abi: json.abi, bytecode: json.bytecode.object }
}

async function waitForConfirmations (client, hash, confirmations, onWait) {
  const started = Date.now()
  const receipt = await client.waitForTransactionReceipt({ hash, confirmations })
  const latencyMs = Date.now() - started
  onWait?.({ receipt, latencyMs })
  return receipt
}

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

async function main () {
  const rpcUrl = env('BASE_SEPOLIA_RPC', 'https://sepolia.base.org')
  const pk = requireEnv('STAKE_DEPLOYER_PK')
  const account = privateKeyToAccount(pk.startsWith('0x') ? pk : `0x${pk}`)
  const arbiter = env('STAKE_ARBITER_ADDR', account.address)
  const confirmations = Number(env('STAKE_CONFIRMATIONS', '2'))
  const allowLocal = env('STAKE_ALLOW_LOCAL_RPC') === '1'
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)/.test(rpcUrl)
  if (!/^https:/.test(rpcUrl) && !(allowLocal && isLocal)) {
    console.error('[stake-public] BASE_SEPOLIA_RPC must be https. For a fork, set STAKE_ALLOW_LOCAL_RPC=1 (the row is then marked a fork).')
    process.exit(2)
  }
  // A local RPC is a fork of Base Sepolia, not the public testnet. Say so in the row.
  const isFork = isLocal
  const { abi, bytecode } = artifact()

  const publicClient = createPublicClient({ chain: baseSepolia, transport: http(rpcUrl) })
  const walletClient = createWalletClient({ account, chain: baseSepolia, transport: http(rpcUrl) })

  const chainId = await publicClient.getChainId()
  if (chainId !== EXPECTED_CHAIN_ID) {
    throw new Error(`unexpected chain id ${chainId}; scenario 22 is Base Sepolia (${EXPECTED_CHAIN_ID}) only`)
  }

  const balance = await publicClient.getBalance({ address: account.address })
  if (balance < BOND * 4n) {
    throw new Error(`deployer holds ${formatEther(balance)} ETH; needs headroom for deploy + ${formatEther(BOND)} bond`)
  }

  // 1 — deploy the lock contract.
  const deployHash = await walletClient.deployContract({
    abi,
    bytecode,
    // 1-of-1 proposer (the deployer by default), one reviewer, no bonds, no
    // second reviewer set and no appeal window: the simplest deployment that
    // still supports a challenge round. Empty second set + zero windows keep
    // the scenario 20-26 behaviour; scenarios 29 and 30 measure the 27/28 sets
    // and the reviewer registry.
    args: [
      [arbiter], 1n, [arbiter], 1n, [], 0n,
      BigInt(DISPUTE_WINDOW_SECONDS), BigInt(REVIEW_WINDOW_SECONDS), 0n,
      0n, 0n, 0n, 0n,
      0n, 0n
    ]
  })
  let deployLatencyMs = 0
  const deployReceipt = await waitForConfirmations(publicClient, deployHash, confirmations, ({ latencyMs }) => {
    deployLatencyMs = latencyMs
  })
  const contract = deployReceipt.contractAddress
  if (!contract) throw new Error('deploy receipt has no contract address')

  // 2 — a fresh identity plays the root issuer; it holds no ETH.
  const rootParty = await party()
  const subject = (await party()).peerId
  const issuer = new TrustManager({ ...rootParty, libp2p: null })
  const verifier = new TrustManager({ ...(await party()), libp2p: null })

  const chain = await issuer.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })

  // 3 — unstaked: the chain says no bond.
  const emptySnapshot = await evmStakeSnapshot({ rpcUrl, contract, peerIds: [rootParty.peerId] })
  verifier.setStakeRequirement(createStakePolicy({ minUnits: Number(BOND), snapshot: emptySnapshot }))
  const beforeLock = await verifier.verify({ chain, claimedSubject: subject })
  const unstakedRejected = beforeLock.valid === false && beforeLock.reason === STAKE_REASONS.missing

  // 4 — lock the bond on the public chain.
  const lockUntil = BigInt(Math.floor(Date.now() / 1000) + LOCK_SECONDS)
  const lockHash = await walletClient.writeContract({
    address: contract,
    abi,
    functionName: 'lock',
    args: [peerIdHash(rootParty.peerId), lockUntil],
    value: BOND
  })
  let lockLatencyMs = 0
  const lockReceipt = await waitForConfirmations(publicClient, lockHash, confirmations, ({ latencyMs }) => {
    lockLatencyMs = latencyMs
  })

  const stakedSnapshot = await evmStakeSnapshot({ rpcUrl, contract, peerIds: [rootParty.peerId] })
  const stakedPolicy = createStakePolicy({
    minUnits: Number(BOND),
    requireEvidence: true,
    snapshot: stakedSnapshot
  })
  verifier.setStakeRequirement(stakedPolicy)
  issuer.setStakeRequirement(stakedPolicy)
  const stakedAccepted = (await verifier.verify({ chain, claimedSubject: subject })).valid === true

  // 5 — slash with a double-issue evidence hash.
  const twin = await issuer.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })
  const evidence = buildDoubleIssueEvidence([chain[0], twin[0]])
  const slashHash = await walletClient.writeContract({
    address: contract,
    abi,
    functionName: 'slash',
    args: [peerIdHash(rootParty.peerId), BOND, evidence.evidenceHash]
  })
  let slashLatencyMs = 0
  const slashReceipt = await waitForConfirmations(publicClient, slashHash, confirmations, ({ latencyMs }) => {
    slashLatencyMs = latencyMs
  })

  const slashedSnapshot = await evmStakeSnapshot({ rpcUrl, contract, peerIds: [rootParty.peerId] })
  verifier.setStakeRequirement(createStakePolicy({
    minUnits: Number(BOND),
    requireEvidence: true,
    snapshot: slashedSnapshot
  }))
  const afterSlash = await verifier.verify({ chain, claimedSubject: subject })
  const slashedRejected = afterSlash.valid === false && afterSlash.reason === STAKE_REASONS.slashed
  const evidenceOnChain = slashedSnapshot.locks.get(rootParty.peerId)?.evidenceHash === evidence.evidenceHash

  const passed = unstakedRejected && stakedAccepted && slashedRejected && evidenceOnChain

  const row = {
    id: '22-stake-public-sample',
    result: {
      passed,
      reason: passed
        ? 'one Base Sepolia deployment of StakeLock: an unstaked root was refused as root stake missing, accepted after 0.001 ETH was locked on a public testnet, and refused as root stake slashed after the arbiter proposed a slash carrying a double-issue evidence hash; two confirmations per transaction; one sample of plumbing on a testnet, not a cost curve, a liveness bound, or finality'
        : `unstaked=${unstakedRejected} staked=${stakedAccepted} slashed=${slashedRejected}(${afterSlash.reason}) evidenceOnChain=${evidenceOnChain}`
    },
    metrics: {
      public: !isFork,
      chain: isFork ? 'base-sepolia-fork' : 'base-sepolia',
      chainId,
      contract,
      arbiterIsDeployer: arbiter.toLowerCase() === account.address.toLowerCase(),
      confirmations,
      bondWei: Number(BOND),
      bondEth: formatEther(BOND),
      lockSeconds: LOCK_SECONDS,
      disputeWindowSeconds: DISPUTE_WINDOW_SECONDS,
      blockNumber: slashedSnapshot.sourceRef.blockNumber,
      blockHash: slashedSnapshot.sourceRef.blockHash,
      lockBlockNumber: Number(lockReceipt.blockNumber),
      slashBlockNumber: Number(slashReceipt.blockNumber),
      deployBlockNumber: Number(deployReceipt.blockNumber),
      deployTxHash: deployHash,
      lockTxHash: lockHash,
      slashTxHash: slashHash,
      gasUsedLock: Number(lockReceipt.gasUsed),
      gasUsedSlash: Number(slashReceipt.gasUsed),
      gasUsedDeploy: Number(deployReceipt.gasUsed),
      effectiveGasPriceWei: Number(lockReceipt.effectiveGasPrice ?? 0n),
      latencyMs: { deploy: deployLatencyMs, lock: lockLatencyMs, slash: slashLatencyMs },
      unstakedRejected,
      stakedAccepted,
      slashedRejected,
      evidenceOnChain,
      evidenceKind: evidence.kind,
      evidenceHash: evidence.evidenceHash,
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

  console.log(passed ? 'PASS  22-stake-public-sample' : 'FAIL  22-stake-public-sample', '—', row.result.reason)
  console.log(`[stake-public] chainId ${chainId} contract ${contract} blocks ${row.metrics.deployBlockNumber}/${row.metrics.lockBlockNumber}/${row.metrics.slashBlockNumber}`)
  console.log(`[stake-public] gas deploy ${row.metrics.gasUsedDeploy} lock ${row.metrics.gasUsedLock} slash ${row.metrics.gasUsedSlash} | latency ms ${JSON.stringify(row.metrics.latencyMs)}`)
  console.log(`[stake-public] appended to ${canonicalPath}`)
  if (!passed) process.exitCode = 1
}

main().catch(err => {
  console.error('[stake-public] failed:', err.message)
  process.exit(1)
})
