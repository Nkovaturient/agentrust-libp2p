/**
 * Open a live referee round on Base Sepolia for the public referee page.
 *
 * The page at docs/index.html lets a referee join the registry and vote from their own
 * wallet. This script is the maintainer side: it deploys one registry contract, waits for
 * at least three people to join, then opens the dispute and draws the second set from
 * whoever joined. It writes docs/referee.json, which the page reads.
 *
 * Reads the RPC and the deployer key from the environment or a gitignored .env only.
 * Nothing is logged or written except public addresses, hashes and the phase.
 *
 * Env:
 *   BASE_SEPOLIA_RPC       default https://sepolia.base.org
 *   STAKE_DEPLOYER_PK      required, funded with testnet ETH (about 0.01 ETH of headroom)
 *   STAKE_CONFIRMATIONS    optional, default 2
 *   STAKE_REVIEW_WINDOW    optional, default 604800 (7 days, how long referees may vote)
 *   STAKE_WAIT_MEMBERS     optional, default 3 — the registry size that opens the dispute
 *   STAKE_POLL_SECONDS     optional, default 15
 *
 * Usage: npm run experiment:referee:open
 * Writes docs/referee.json. Does not append a canonical row; row 33 is recorded after the vote.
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

function writeRefereeFile (value) {
  const path = resolve(root, 'docs/referee.json')
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
  console.log(`[referee-round] wrote ${path}`)
}

async function main () {
  const rpcUrl = env('BASE_SEPOLIA_RPC', 'https://sepolia.base.org')
  const pk = env('STAKE_DEPLOYER_PK')
  if (!pk) {
    console.error('[referee-round] missing STAKE_DEPLOYER_PK. Set it in the environment or in .env (gitignored).')
    process.exit(2)
  }
  const account = privateKeyToAccount(pk.startsWith('0x') ? pk : `0x${pk}`)
  const confirmations = Number(env('STAKE_CONFIRMATIONS', '2'))
  const reviewWindow = BigInt(Number(env('STAKE_REVIEW_WINDOW', '604800')))
  const disputeWindow = BigInt(Number(env('STAKE_DISPUTE_WINDOW', '3600')))
  const waitMembers = Number(env('STAKE_WAIT_MEMBERS', '3'))
  const pollSeconds = Number(env('STAKE_POLL_SECONDS', '15'))
  const slashBond = parseEther(env('STAKE_SLASH_BOND_ETH', '0.0001'))
  const challengeBond = parseEther(env('STAKE_CHALLENGE_BOND_ETH', '0.0001'))
  const reviewerBond = parseEther(env('STAKE_REVIEWER_BOND_ETH', '0.00005'))
  const float = parseEther(env('STAKE_ACTOR_FLOAT_ETH', '0.0005'))

  const { abi, bytecode } = artifact()
  const transport = http(rpcUrl)
  const publicClient = createPublicClient({ chain: baseSepolia, transport })
  const walletClient = createWalletClient({ account, chain: baseSepolia, transport })

  const chainId = await publicClient.getChainId()
  if (chainId !== baseSepolia.id) throw new Error(`unexpected chain id ${chainId}; this opens Base Sepolia rounds only`)
  const balance = await publicClient.getBalance({ address: account.address })
  if (balance < parseEther('0.01')) throw new Error(`deployer holds ${formatEther(balance)} ETH; needs about 0.01 ETH of headroom`)

  // Harness-side actors only: the proposers, the first reviewer set, and the deployer.
  // Referees are never generated or funded here — they join from the page with their own wallet.
  const harness = Array.from({ length: 3 }, () => privateKeyToAccount(generatePrivateKey()))
  const proposers = [account.address, harness[0].address, privateKeyToAccount(generatePrivateKey()).address]
  const level1 = harness.slice(1, 3).concat([privateKeyToAccount(generatePrivateKey())])
  const clients = new Map(harness.map(a => [a.address, createWalletClient({ account: a, chain: baseSepolia, transport })]))
  clients.set(level1[2].address, createWalletClient({ account: level1[2], chain: baseSepolia, transport }))

  const send = async (client, functionName, args, value = 0n) => {
    const hash = await client.writeContract({ address: contract, abi, functionName, args, value })
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations })
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted on chain`)
    return hash
  }

  let contract = ''
  {
    const hash = await walletClient.deployContract({
      abi,
      bytecode,
      args: [
        proposers, 2n,
        level1.map(a => a.address), 2n,
        [], 0n,
        disputeWindow, reviewWindow, 0n,
        slashBond, challengeBond, reviewerBond, 0n,
        3n, 2n
      ]
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations })
    contract = receipt.contractAddress
    if (!contract) throw new Error('deploy receipt has no contract address')
  }
  console.log(`[referee-round] contract ${contract}`)

  writeRefereeFile({
    chainId,
    contract,
    phase: 'waiting_for_registry',
    drawSize: 3,
    posthocThreshold: 2,
    reviewerBondWei: reviewerBond.toString(),
    reviewWindowSeconds: Number(reviewWindow),
    openedAt: new Date().toISOString()
  })

  // Fund the harness actors (not referees).
  for (const a of [...harness, level1[2]]) {
    const hash = await walletClient.sendTransaction({ to: a.address, value: float })
    await publicClient.waitForTransactionReceipt({ hash, confirmations })
  }

  // Wait for real referees to join from their own wallets.
  const registrySize = () => publicClient.readContract({ address: contract, abi, functionName: 'registrySize' })
  let size = Number(await registrySize())
  console.log(`[referee-round] registrySize ${size}; waiting for ${waitMembers}. Share the page and wait.`)
  while (size < waitMembers) {
    await new Promise(r => setTimeout(r, pollSeconds * 1000))
    size = Number(await registrySize())
    console.log(`[referee-round] registrySize ${size}`)
  }

  // Open the dispute: lock, two slash approvals, challenge, a split first-level review.
  const r1 = await evidenceFor()
  const h1 = peerIdHash(r1.peerId)
  const lockUntil = BigInt(Math.floor(Date.now() / 1000) + LOCK_SECONDS)
  await send(walletClient, 'lock', [h1, lockUntil], LOCK_VALUE)
  await send(clients.get(harness[0].address), 'slash', [h1, SLASH_AMOUNT, r1.evidence.evidenceHash], slashBond)
  await send(walletClient, 'slash', [h1, SLASH_AMOUNT, r1.evidence.evidenceHash], 0n)
  await send(walletClient, 'challenge', [h1, r1.evidence.evidenceHash], challengeBond)
  const level1Clients = [clients.get(harness[1].address), clients.get(harness[2].address), clients.get(level1[2].address)]
  await send(level1Clients[0], 'review', [h1, r1.evidence.evidenceHash, true], reviewerBond)
  await send(level1Clients[1], 'review', [h1, r1.evidence.evidenceHash, true], reviewerBond)
  await send(level1Clients[2], 'review', [h1, r1.evidence.evidenceHash, false], reviewerBond)
  await send(walletClient, 'adjudicate', [h1])
  const drawn = await publicClient.readContract({ address: contract, abi, functionName: 'drawnOf', args: [h1] })
  const head = Number((await publicClient.getBlock()).number)

  writeRefereeFile({
    chainId,
    contract,
    phase: 'vote_open',
    peerIdHash: h1,
    evidenceHash: r1.evidence.evidenceHash,
    drawSize: 3,
    posthocThreshold: 2,
    reviewerBondWei: reviewerBond.toString(),
    reviewWindowSeconds: Number(reviewWindow),
    drawn,
    registrySize: Number(await registrySize()),
    openedAt: new Date().toISOString(),
    headBlockNumber: head
  })

  console.log(`[referee-round] dispute open: peerIdHash ${h1}`)
  console.log(`[referee-round] drawn ${drawn.join(', ')}`)
  console.log('[referee-round] two of the three drawn must vote; anyone may then call adjudicate.')
  console.log('[referee-round] commit docs/referee.json so the shared page points at this round.')
}

main().catch(err => {
  console.error('[referee-round] failed:', err.message)
  process.exit(1)
})
