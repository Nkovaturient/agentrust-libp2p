/**
 * Scenario 29 — the scenario 27/28 StakeLock ABI measured on Base Sepolia.
 *
 * Scenario 22 is one 1-of-1 deployment of the older constructor. This script is
 * the parity row: the same 13-argument contract the anvil rows 27 and 28 use,
 * with 2-of-3 proposers, a 2-of-3 first reviewer set, a disjoint 3-of-5 second
 * set and a non-zero appeal window, driven on a real testnet.
 *
 * Reads the RPC and a funded key from the environment only. Nothing is written
 * to disk, logged, or committed: the script prints addresses, hashes and
 * booleans, never a key or the RPC credentials. The other ten actors are
 * generated in-process and funded from the deployer with a small float.
 *
 * Env:
 *   BASE_SEPOLIA_RPC      default https://sepolia.base.org (https required unless
 *                         STAKE_ALLOW_LOCAL_RPC=1, which is recorded as a fork)
 *   STAKE_DEPLOYER_PK     required, 0x-prefixed hex, funded with testnet ETH
 *   STAKE_CONFIRMATIONS   optional, default 2
 *   STAKE_APPEAL_WINDOW   optional, default 60 seconds
 *   STAKE_REVIEW_WINDOW   optional, default 1800 seconds
 *   STAKE_DISPUTE_WINDOW  optional, default 3600 seconds
 *
 *   STAKE_DRAW_SIZE       optional, default 0. Set to 3 with STAKE_APPEAL_WINDOW=0 to measure
 *                         the scenario 30 registry draw (row `31-stake-public-draw`) instead;
 *                         STAKE_POSTHOC_THRESHOLD (default 2) must then be set.
 *   STAKE_REFEREE_PKS     optional, six comma-separated 0x keys (five registry members and one
 *                         leaver) supplied by the referees themselves. When set, the script never
 *                         generates or funds those keys and records them as externally supplied.
 *                         Referees can also join and vote on their own with `scripts/referee.mjs`.
 *
 * Usage: npm run experiment:stake:public:multisig
 * Writes one row to results/experiment-run-canonical.json: `29-stake-public-multisig`, or
 * `31-stake-public-draw` when STAKE_DRAW_SIZE is set.
 */

import { execFileSync } from 'child_process'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'
import { buildDoubleIssueEvidence } from '@agentrust/trust/stakeEvidence'
import { peerIdHash } from '../packages/experiments/lib/evmStake.js'

import { createPublicClient, createWalletClient, http, parseEther, formatEther } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXPECTED_CHAIN_ID = baseSepolia.id // 84532
const LOCK_VALUE = parseEther('0.001')
const SLASH_AMOUNT = parseEther('0.0005')
const LOCK_SECONDS = 3600

function env (name, fallback) {
  if (process.env[name] && process.env[name] !== '') return process.env[name]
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

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

async function evidenceFor () {
  const rootParty = await party()
  const subject = (await party()).peerId
  const issuer = new TrustManager({ ...rootParty, libp2p: null })
  const a = await issuer.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })
  const b = await issuer.issue({ subjectPeerId: subject, action: 'relay:forward', delegatable: false })
  return { peerId: rootParty.peerId, evidence: buildDoubleIssueEvidence([a[0], b[0]]) }
}

async function main () {
  const rpcUrl = env('BASE_SEPOLIA_RPC', 'https://sepolia.base.org')
  const pk = requireEnv('STAKE_DEPLOYER_PK')
  const account = privateKeyToAccount(pk.startsWith('0x') ? pk : `0x${pk}`)
  const confirmations = Number(env('STAKE_CONFIRMATIONS', '2'))
  const allowLocal = env('STAKE_ALLOW_LOCAL_RPC') === '1'
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)/.test(rpcUrl)
  if (!/^https:/.test(rpcUrl) && !(allowLocal && isLocal)) {
    console.error('[stake-public] BASE_SEPOLIA_RPC must be https. For a fork set STAKE_ALLOW_LOCAL_RPC=1 (the row is then marked a fork).')
    process.exit(2)
  }
  const isFork = isLocal

  const disputeWindow = BigInt(Number(env('STAKE_DISPUTE_WINDOW', '3600')))
  const reviewWindow = BigInt(Number(env('STAKE_REVIEW_WINDOW', '1800')))
  const appealWindowSeconds = Number(env('STAKE_APPEAL_WINDOW', '60'))
  const appealWindow = BigInt(appealWindowSeconds)
  const drawSize = Number(env('STAKE_DRAW_SIZE', '0'))
  const posthocThreshold = Number(env('STAKE_POSTHOC_THRESHOLD', '0'))
  if (drawSize > 0 && appealWindowSeconds > 0) {
    throw new Error('the draw row settles right after the drawn verdict; set STAKE_APPEAL_WINDOW=0')
  }
  const slashBond = parseEther(env('STAKE_SLASH_BOND_ETH', '0.0001'))
  const challengeBond = parseEther(env('STAKE_CHALLENGE_BOND_ETH', '0.0001'))
  const reviewerBond = parseEther(env('STAKE_REVIEWER_BOND_ETH', '0.00005'))
  const appealBond = parseEther(env('STAKE_APPEAL_BOND_ETH', '0.0001'))
  const float = parseEther(env('STAKE_ACTOR_FLOAT_ETH', '0.001'))
  const minHeadroom = parseEther(env('STAKE_MIN_HEADROOM_ETH', '0.01'))

  const { abi, bytecode } = artifact()
  const transport = http(rpcUrl)
  const publicClient = createPublicClient({ chain: baseSepolia, transport })
  const walletClient = createWalletClient({ account, chain: baseSepolia, transport })

  const chainId = await publicClient.getChainId()
  if (chainId !== EXPECTED_CHAIN_ID) {
    throw new Error(`unexpected chain id ${chainId}; scenario 29 is Base Sepolia (${EXPECTED_CHAIN_ID}) only`)
  }
  const balance = await publicClient.getBalance({ address: account.address })
  if (balance < minHeadroom) {
    throw new Error(`deployer holds ${formatEther(balance)} ETH; needs headroom (set STAKE_MIN_HEADROOM_ETH)`)
  }

  const latency = { deploy: 0, funding: 0, send: 0 }
  const send = async (client, functionName, args, value = 0n) => {
    const hash = await client.writeContract({ address: contract, abi, functionName, args, value })
    const started = Date.now()
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations })
    latency.send += Date.now() - started
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted on chain`)
    return { hash, receipt }
  }
  const expectRevert = async (client, functionName, args, regex, value = 0n) => {
    try {
      await publicClient.simulateContract({ account: client.account, address: contract, abi, functionName, args, value })
      return { refused: false, reason: 'no revert' }
    } catch (err) {
      const text = `${err?.shortMessage ?? ''} ${err?.cause?.reason ?? ''} ${err?.cause?.data ?? ''}`
      return { refused: regex.test(text), reason: text.trim().slice(0, 120) }
    }
  }

  // External referee keys: never generated or funded here. Only used by the draw row.
  const externalRefereeKeys = (env('STAKE_REFEREE_PKS', '') || '')
    .split(',').map(k => k.trim()).filter(Boolean)
  let externalReferees = []
  if (externalRefereeKeys.length > 0) {
    if (externalRefereeKeys.length !== 6) throw new Error('STAKE_REFEREE_PKS needs six keys: five registry members and one leaver')
    externalReferees = externalRefereeKeys.map(k => privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`))
  }

  // Actors generated in-process: 1 proposer, 3 first-level reviewers, 5 registry members and a
  // leaver for the draw row. With external referee keys, the last six are not generated here.
  const generatedCount = drawSize > 0 ? (externalReferees.length > 0 ? 4 : 10) : 9
  const ephemeral = Array.from({ length: generatedCount }, () => privateKeyToAccount(generatePrivateKey()))
  const proposers = [account.address, ephemeral[0].address, privateKeyToAccount(generatePrivateKey()).address]
  const level1 = ephemeral.slice(1, 4)
  const level2 = ephemeral.slice(4, 9)
  const clients = new Map()
  for (const a of [...ephemeral, ...externalReferees]) {
    const client = createWalletClient({ account: a, chain: baseSepolia, transport })
    clients.set(a.address, client)
    clients.set(a.address.toLowerCase(), client)
  }

  let deployLatencyMs = 0
  let contract = ''
  {
    const hash = await walletClient.deployContract({
      abi,
      bytecode,
      args: [
        proposers, 2n,
        level1.map(a => a.address), 2n,
        drawSize > 0 ? [] : level2.map(a => a.address), drawSize > 0 ? 0n : 3n,
        disputeWindow, reviewWindow, appealWindow,
        slashBond, challengeBond, reviewerBond, appealBond,
        BigInt(drawSize), BigInt(posthocThreshold)
      ]
    })
    const started = Date.now()
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations })
    deployLatencyMs = Date.now() - started
    contract = receipt.contractAddress
    if (!contract) throw new Error('deploy receipt has no contract address')
  }

  // Fund the ephemeral actors so they can post bonds and pay gas.
  const fundStart = Date.now()
  for (const a of ephemeral) {
    const hash = await walletClient.sendTransaction({ to: a.address, value: float })
    await publicClient.waitForTransactionReceipt({ hash, confirmations })
  }
  latency.funding = Date.now() - fundStart

  const reviewState = async hash => {
    const [state, approvals, reviewApprove, reviewReject] = await publicClient.readContract({
      address: contract, abi, functionName: 'verdictOf', args: [hash]
    })
    return { state: Number(state), approvals: Number(approvals), reviewApprove: Number(reviewApprove), reviewReject: Number(reviewReject) }
  }
  const accounting = async hash => {
    const onChain = await publicClient.readContract({ address: contract, abi, functionName: 'accountedFor', args: [hash] })
    const held = await publicClient.getBalance({ address: contract })
    return { accounted: onChain, held, surplus: held - onChain, conserved: held >= onChain }
  }
  const blockAt = async () => Number((await publicClient.getBlock()).number)

  const drawnOf = async hash => {
    const out = await publicClient.readContract({ address: contract, abi, functionName: 'drawnOf', args: [hash] })
    return out.map(a => a.toLowerCase())
  }
  const registrySize = () => publicClient.readContract({ address: contract, abi, functionName: 'registrySize' })

  let passed = false
  let row = null

  if (drawSize > 0) {
    // ── scenario 31: the second set is drawn from a live registry ─────────
    const refereeSet = externalReferees.length > 0 ? externalReferees : ephemeral.slice(4, 10)
    const stay = refereeSet.slice(0, 5)
    const leaver = refereeSet[5]
    const memberClients = new Map(stay.map(m => [m.address.toLowerCase(), clients.get(m.address.toLowerCase())]))
    if (memberClients.has(undefined) || !clients.has(leaver.address.toLowerCase())) throw new Error('referee client missing')

    for (const m of stay) await send(clients.get(m.address.toLowerCase()), 'join', [], reviewerBond)
    await send(clients.get(leaver.address.toLowerCase()), 'join', [], reviewerBond)
    const sixIn = Number(await registrySize()) === 6
    await send(clients.get(leaver.address.toLowerCase()), 'leave', [])
    const registryFilled = sixIn && Number(await registrySize()) === 5
    const joinedBySelf = true // every join() above is sent by the member's own key

    const r1 = await evidenceFor()
    const h1 = peerIdHash(r1.peerId)
    const lockUntil = BigInt(Math.floor(Date.now() / 1000) + LOCK_SECONDS)
    await send(walletClient, 'lock', [h1, lockUntil], LOCK_VALUE)
    await send(clients.get(ephemeral[0].address), 'slash', [h1, SLASH_AMOUNT, r1.evidence.evidenceHash], slashBond)
    await send(walletClient, 'slash', [h1, SLASH_AMOUNT, r1.evidence.evidenceHash], 0n)
    await send(walletClient, 'challenge', [h1, r1.evidence.evidenceHash], challengeBond)
    await send(clients.get(level1[0].address), 'review', [h1, r1.evidence.evidenceHash, true], reviewerBond)
    await send(clients.get(level1[1].address), 'review', [h1, r1.evidence.evidenceHash, true], reviewerBond)
    await send(clients.get(level1[2].address), 'review', [h1, r1.evidence.evidenceHash, false], reviewerBond)

    const drawnBefore = await drawnOf(h1)
    await send(walletClient, 'adjudicate', [h1])
    const drawn = await drawnOf(h1)
    const drawnAfterVerdict = drawnBefore.length === 0 && drawn.length === 3
    const drawnDistinct = new Set(drawn).size === 3
    const drawnFromRegistry = drawn.every(a => stay.some(m => m.address.toLowerCase() === a))

    const notDrawn = stay.find(m => !drawn.includes(m.address.toLowerCase()))
    const outsider = await expectRevert(
      clients.get(notDrawn.address.toLowerCase()), 'review2', [h1, r1.evidence.evidenceHash, true], /not reviewer/, reviewerBond
    )
    const outsiderRefused = outsider.refused

    await send(memberClients.get(drawn[0]), 'review2', [h1, r1.evidence.evidenceHash, true], reviewerBond)
    const oneOfThree = await expectRevert(walletClient, 'adjudicate', [h1], /review pending/)
    const drawnQuorumRequired = oneOfThree.refused
    await send(memberClients.get(drawn[1]), 'review2', [h1, r1.evidence.evidenceHash, true], reviewerBond)
    await send(walletClient, 'adjudicate', [h1])
    const drawnSetSettles = (await reviewState(h1)).state === 3

    const accounted = await publicClient.readContract({ address: contract, abi, functionName: 'accountedFor', args: [h1] })
    const held = await publicClient.getBalance({ address: contract })
    const registryStake = reviewerBond * 5n
    const balanceConserved = held >= accounted + registryStake
    const headBlockNumber = await blockAt()

    passed = joinedBySelf && registryFilled && drawnAfterVerdict && drawnDistinct && drawnFromRegistry
      && outsiderRefused && drawnQuorumRequired && drawnSetSettles && balanceConserved
    row = {
      id: '31-stake-public-draw',
      result: {
        passed,
        reason: passed
          ? 'one Base Sepolia deployment with drawSize = 3: five registry members joined with their own bond and one joined and left, no second set existed until the verdict, three distinct registry members were drawn after a split 2-of-3 verdict, a member who was not drawn was refused as not reviewer, one of three drew could not decide and two of three settled, and the contract held the bond plus every registry stake; the set is drawn after the dispute exists, and an adversary holding most registry bonds still dominates the draw'
          : `filled=${registryFilled} drawn=${drawnAfterVerdict} distinct=${drawnDistinct} fromRegistry=${drawnFromRegistry} outsider=${outsiderRefused} quorum=${drawnQuorumRequired} settles=${drawnSetSettles} accounting=${balanceConserved}`
      },
      metrics: {
        public: !isFork,
        chain: isFork ? 'base-sepolia-fork' : 'base-sepolia',
        chainId,
        contract,
        confirmations,
        proposers: proposers.length,
        proposerThreshold: 2,
        reviewers: level1.length,
        reviewerThreshold: 2,
        drawSize,
        posthocThreshold,
        registryMembers: 5,
        joinedBySelf,
        registryFilled,
        drawnAfterVerdict,
        drawnCount: drawn.length,
        drawnDistinct,
        drawnFromRegistry,
        outsiderRefused,
        drawnQuorumRequired,
        drawnSetSettles,
        balanceConserved,
        registryStakeWei: registryStake.toString(),
        externalRefereeKeys: externalReferees.length,
        signersFundedByDeployer: ephemeral.length,
        signerIndependence: externalReferees.length > 0
          ? 'partial: the six referee keys were supplied from outside the deployer and never generated or funded by it; the deployer key still submitted the dispute and ran the harness, so this records funding independence, not separate machines'
          : 'not claimed: one deployer funded every actor key; the runs prove threshold mechanics, not independent operators',
        disputeWindowSeconds: Number(disputeWindow),
        reviewWindowSeconds: Number(reviewWindow),
        bondsWei: {
          slash: slashBond.toString(),
          challenge: challengeBond.toString(),
          reviewer: reviewerBond.toString()
        },
        headBlockNumber,
        rejectReasons: { quorum: oneOfThree.reason, notDrawn: outsider.reason },
        latencyMs: latency,
        deployLatencyMs,
        measuredAt: new Date().toISOString(),
        measuredNodeVersion: process.version
      }
    }
  } else {
  // ── round 1: split verdict, escalation, appeal, rejection ──────────────
  const r1 = await evidenceFor()
  const h1 = peerIdHash(r1.peerId)
  const lockUntil = BigInt(Math.floor(Date.now() / 1000) + LOCK_SECONDS)
  await send(walletClient, 'lock', [h1, lockUntil], LOCK_VALUE)
  await send(clients.get(ephemeral[0].address), 'slash', [h1, SLASH_AMOUNT, r1.evidence.evidenceHash], slashBond)
  const secondApproval = await send(walletClient, 'slash', [h1, SLASH_AMOUNT, r1.evidence.evidenceHash], 0n)
  const challenged = await send(walletClient, 'challenge', [h1, r1.evidence.evidenceHash], challengeBond)

  // First-level: two approve, one dissent.
  await send(clients.get(level1[0].address), 'review', [h1, r1.evidence.evidenceHash, true], reviewerBond)
  await send(clients.get(level1[1].address), 'review', [h1, r1.evidence.evidenceHash, true], reviewerBond)
  await send(clients.get(level1[2].address), 'review', [h1, r1.evidence.evidenceHash, false], reviewerBond)
  await send(walletClient, 'adjudicate', [h1])
  const splitEscalated = (await reviewState(h1)).state === 4

  // Second-level: two of five cannot decide, three can.
  await send(clients.get(level2[0].address), 'review2', [h1, r1.evidence.evidenceHash, true], reviewerBond)
  await send(clients.get(level2[1].address), 'review2', [h1, r1.evidence.evidenceHash, true], reviewerBond)
  const early = await expectRevert(walletClient, 'adjudicate', [h1], /review pending/)
  const secondSetQuorumRequired = early.refused
  await send(clients.get(level2[2].address), 'review2', [h1, r1.evidence.evidenceHash, true], reviewerBond)
  await send(walletClient, 'adjudicate', [h1])
  const verdictHeldInWindow = (await reviewState(h1)).state === 5

  const earlyFinalize = await expectRevert(walletClient, 'finalize', [h1], /appeal window open/)
  const finalizeBeforeWindowRefused = earlyFinalize.refused

  const bareAppeal = await expectRevert(walletClient, 'appeal', [h1, r1.evidence.evidenceHash], /appeal bond/)
  const appealRequiresBond = bareAppeal.refused

  await send(walletClient, 'appeal', [h1, r1.evidence.evidenceHash], appealBond)
  const appealReopensReview = (await reviewState(h1)).state === 4

  await send(clients.get(level2[0].address), 'review2', [h1, r1.evidence.evidenceHash, false], reviewerBond)
  await send(clients.get(level2[1].address), 'review2', [h1, r1.evidence.evidenceHash, false], reviewerBond)
  await send(clients.get(level2[2].address), 'review2', [h1, r1.evidence.evidenceHash, false], reviewerBond)
  await send(walletClient, 'adjudicate', [h1])
  const appealRejectionCancels = (await reviewState(h1)).state === 0

  // ── round 2: unanimous uphold, held for the window, finalized after ────
  const r2 = await evidenceFor()
  const h2 = peerIdHash(r2.peerId)
  await send(walletClient, 'lock', [h2, lockUntil], LOCK_VALUE)
  await send(clients.get(ephemeral[0].address), 'slash', [h2, SLASH_AMOUNT, r2.evidence.evidenceHash], slashBond)
  await send(walletClient, 'slash', [h2, SLASH_AMOUNT, r2.evidence.evidenceHash], 0n)
  await send(walletClient, 'challenge', [h2, r2.evidence.evidenceHash], challengeBond)
  await send(clients.get(level1[0].address), 'review', [h2, r2.evidence.evidenceHash, true], reviewerBond)
  await send(clients.get(level1[1].address), 'review', [h2, r2.evidence.evidenceHash, true], reviewerBond)
  await send(walletClient, 'adjudicate', [h2])
  const secondRoundHeld = (await reviewState(h2)).state === 5

  // Wait out the appeal window (the testnet has no time warp).
  await new Promise(r => setTimeout(r, (appealWindowSeconds + 4) * 1000))
  await send(walletClient, 'finalize', [h2])
  const finalizeAfterWindow = (await reviewState(h2)).state === 3

  const acc1 = await accounting(h1)
  const acc2 = await accounting(h2)
  const balanceConserved = acc1.conserved && acc2.conserved
  const headBlockNumber = await blockAt()

  passed = splitEscalated && secondSetQuorumRequired && verdictHeldInWindow
    && finalizeBeforeWindowRefused && appealRequiresBond && appealReopensReview
    && appealRejectionCancels && secondRoundHeld && finalizeAfterWindow && balanceConserved

  row = {
    id: '29-stake-public-multisig',
    result: {
      passed,
      reason: passed
        ? 'one Base Sepolia deployment of the scenario 27/28 StakeLock ABI: 2-of-3 proposers reached the threshold, a challenge opened the 2-of-3 first reviewer set, a split verdict escalated to a disjoint 3-of-5 second set where two votes could not decide and three upheld, the upheld verdict was held for the appeal window and an early finalize was refused, a bonded appeal reopened the round and the second set rejected and cancelled the slash, and an unappealed verdict finalized after the window; one testnet sample, not a cost curve or a finality claim'
        : `escalated=${splitEscalated} quorum=${secondSetQuorumRequired} held=${verdictHeldInWindow} earlyFinalize=${finalizeBeforeWindowRefused} bond=${appealRequiresBond} reopen=${appealReopensReview} cancel=${appealRejectionCancels} round2Held=${secondRoundHeld} finalized=${finalizeAfterWindow} accounting=${balanceConserved}`
    },
    metrics: {
      public: !isFork,
      chain: isFork ? 'base-sepolia-fork' : 'base-sepolia',
      chainId,
      contract,
      confirmations,
      proposers: proposers.length,
      proposerThreshold: 2,
      reviewers: level1.length,
      reviewerThreshold: 2,
      reviewers2: level2.length,
      reviewer2Threshold: 3,
      setsDisjoint: level1.every(a => !level2.some(b => b.address === a.address)),
      signersFundedByDeployer: ephemeral.length,
      signerIndependence: 'not claimed: one deployer funded every actor key; the runs prove threshold mechanics, not independent operators',
      disputeWindowSeconds: Number(disputeWindow),
      reviewWindowSeconds: Number(reviewWindow),
      appealWindowSeconds,
      bondsWei: {
        slash: slashBond.toString(),
        challenge: challengeBond.toString(),
        reviewer: reviewerBond.toString(),
        appeal: appealBond.toString()
      },
      splitEscalated,
      secondSetQuorumRequired,
      verdictHeldInWindow,
      finalizeBeforeWindowRefused,
      appealRequiresBond,
      appealReopensReview,
      appealRejectionCancels,
      secondRoundHeld,
      finalizeAfterWindow,
      balanceConserved,
      accountingSurplusWei: { cancelled: acc1.surplus.toString(), settled: acc2.surplus.toString() },
      headBlockNumber,
      secondApprovalTxHash: secondApproval.hash,
      challengeTxHash: challenged.hash,
      rejectReasons: { quorum: early.reason, earlyFinalize: earlyFinalize.reason, bareAppeal: bareAppeal.reason },
      latencyMs: latency,
      deployLatencyMs,
      measuredAt: new Date().toISOString(),
      measuredNodeVersion: process.version
    }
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

  console.log(passed ? `PASS  ${row.id}` : `FAIL  ${row.id}`, '—', row.result.reason)
  console.log(`[stake-public] chainId ${chainId} contract ${contract} block ${row.metrics.headBlockNumber}`)
  console.log(`[stake-public] appended to ${canonicalPath}`)
  if (!passed) process.exitCode = 1
}

main().catch(err => {
  console.error('[stake-public] failed:', err.message)
  process.exit(1)
})
