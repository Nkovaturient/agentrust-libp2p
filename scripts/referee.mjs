/**
 * Referee CLI — a registry member joins, bonds and votes with their own key.
 *
 * This is the operator-side path for a reviewer registry. Each referee runs it
 * on their own machine with their own funded key; the deployer never holds,
 * generates or funds that key. Nothing here prints the key or the RPC.
 *
 * Env:
 *   REFEREE_PRIVATE_KEY     required, 0x-prefixed hex, the referee's own key
 *   STAKE_CONTRACT          required, deployed StakeLock address
 *   STAKE_RPC               optional, default https://sepolia.base.org
 *   STAKE_REVIEWER_BOND_ETH optional, default 0.00005 (the join bond)
 *   REFEREE_CONFIRMATIONS   optional, default 2
 *
 * Usage:
 *   node scripts/referee.mjs status
 *   node scripts/referee.mjs join
 *   node scripts/referee.mjs leave
 *   node scripts/referee.mjs draw   --hash <peerIdHash>
 *   node scripts/referee.mjs vote   --hash <peerIdHash> --evidence <evidenceHash> --uphold|--reject [--set 1|2]
 */

import { readFileSync, existsSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { createPublicClient, createWalletClient, http, parseEther, formatEther } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function arg (name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1]
  return fallback
}

function flag (name) {
  return process.argv.includes(`--${name}`)
}

function requireEnv (name) {
  const value = process.env[name]
  if (!value) {
    console.error(`[referee] missing ${name}. Set it in your own environment; it is never written to disk.`)
    process.exit(2)
  }
  return value
}

function artifact () {
  const out = resolve(root, 'contracts/out/StakeLock.sol/StakeLock.json')
  if (!existsSync(out)) {
    console.error('[referee] contracts/out/StakeLock.sol/StakeLock.json is missing; run `forge build` in contracts/ first.')
    process.exit(2)
  }
  return JSON.parse(readFileSync(out, 'utf8')).abi
}

async function main () {
  const command = process.argv[2]
  if (!command || !['status', 'join', 'leave', 'draw', 'vote'].includes(command)) {
    console.error('[referee] usage: node scripts/referee.mjs status|join|leave|draw|vote')
    process.exit(2)
  }

  const abi = artifact()
  const contract = requireEnv('STAKE_CONTRACT')
  const rpcUrl = process.env.STAKE_RPC || 'https://sepolia.base.org'
  const confirmations = Number(process.env.REFEREE_CONFIRMATIONS || '2')

  const rawKey = process.env.REFEREE_PRIVATE_KEY
  const account = rawKey ? privateKeyToAccount(rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) : null
  const transport = http(rpcUrl)
  const publicClient = createPublicClient({ chain: baseSepolia, transport })
  const walletClient = account ? createWalletClient({ account, chain: baseSepolia, transport }) : null

  const read = (functionName, args = []) => publicClient.readContract({ address: contract, abi, functionName, args })
  const send = async (functionName, args = [], value = 0n) => {
    if (!walletClient) {
      console.error('[referee] REFEREE_PRIVATE_KEY is required for this command.')
      process.exit(2)
    }
    const hash = await walletClient.writeContract({ address: contract, abi, functionName, args, value })
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations })
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted on chain`)
    return hash
  }

  if (command === 'status') {
    const size = await read('registrySize')
    const bond = account ? await read('registryStake', [account.address]) : 0n
    const balance = account ? await publicClient.getBalance({ address: account.address }) : 0n
    console.log(`[referee] contract ${contract}`)
    console.log(`[referee] registrySize ${size}`)
    if (account) {
      console.log(`[referee] address ${account.address}`)
      console.log(`[referee] registryStake ${formatEther(bond)} ETH`)
      console.log(`[referee] balance ${formatEther(balance)} ETH`)
    }
    return
  }

  if (command === 'join') {
    const bond = parseEther(process.env.STAKE_REVIEWER_BOND_ETH || '0.00005')
    const hash = await send('join', [], bond)
    console.log(`[referee] joined ${contract} with ${formatEther(bond)} ETH bond in ${hash}`)
    return
  }

  if (command === 'leave') {
    const hash = await send('leave', [])
    console.log(`[referee] left ${contract} in ${hash}`)
    return
  }

  const hashArg = arg('hash')
  if (!hashArg) {
    console.error(`[referee] ${command} needs --hash <peerIdHash>`)
    process.exit(2)
  }

  if (command === 'draw') {
    const drawn = await read('drawnOf', [hashArg])
    console.log(`[referee] drawn ${drawn.length} member(s) for ${hashArg}: ${drawn.join(', ') || '(none)'}`)
    return
  }

  // vote
  const evidence = arg('evidence')
  if (!evidence) {
    console.error('[referee] vote needs --evidence <evidenceHash>')
    process.exit(2)
  }
  if (!flag('uphold') && !flag('reject')) {
    console.error('[referee] vote needs --uphold or --reject')
    process.exit(2)
  }
  const uphold = flag('uphold')
  const set = arg('set', '2')
  const functionName = set === '1' ? 'review' : 'review2'
  const bond = parseEther(process.env.STAKE_REVIEWER_BOND_ETH || '0.00005')
  const hash = await send(functionName, [hashArg, evidence, uphold], bond)
  console.log(`[referee] ${functionName} ${uphold ? 'uphold' : 'reject'} on ${hashArg} in ${hash}`)
}

main().catch(err => {
  console.error('[referee] failed:', err.message)
  process.exit(1)
})
