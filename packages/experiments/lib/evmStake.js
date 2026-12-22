/**
 * evmStake.js
 * Reads a StakeLock contract over JSON-RPC and produces the same snapshot shape
 * createStakePolicy() expects. The verifier policy stays chain-agnostic; this
 * reader is the only chain-aware part, and it runs outside verify().
 *
 * peerIdHash = sha256(peerIdString), so the contract never stores a Peer ID.
 * Selector 0x08f046f7 is `lockOf(bytes32)`, which returns (units, lockUntil, slashed, evidenceHash).
 */

import { createHash } from 'crypto'

const LOCK_OF_SELECTOR = '0x08f046f7'

function toHex32 (value) {
  const big = BigInt(value)
  return big.toString(16).padStart(64, '0')
}

export function peerIdHash (peerId) {
  return '0x' + createHash('sha256').update(peerId).digest('hex')
}

async function rpc (url, method, params = []) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  if (!res.ok) throw new Error(`rpc ${method} HTTP ${res.status}`)
  const body = await res.json()
  if (body.error) throw new Error(`rpc ${method}: ${body.error.message}`)
  return body.result
}

function decodeLockOf (hex) {
  const raw = hex.replace(/^0x/, '').padEnd(256, '0')
  const units = BigInt('0x' + raw.slice(0, 64))
  const lockUntil = BigInt('0x' + raw.slice(64, 128))
  const slashed = BigInt('0x' + raw.slice(128, 192)) !== 0n
  const evidenceHash = '0x' + raw.slice(192, 256)
  return {
    units: Number(units),
    lockUntilMs: Number(lockUntil) * 1000,
    slashed,
    // A zero hash means the slash carried no evidence a verifier can recompute.
    evidenceHash: /^0x0{64}$/.test(evidenceHash) ? null : evidenceHash
  }
}

/**
 * Read one lock per Peer ID at the current head and freeze it into a snapshot.
 *
 * @param {object} opts
 * @param {string} opts.rpcUrl
 * @param {string} opts.contract
 * @param {string[]} opts.peerIds
 * @param {boolean} [opts.decode]  — decode bytes32 hash instead of sha256(peerId)
 * @returns {Promise<object>} snapshot for createStakePolicy()
 */
export async function evmStakeSnapshot ({ rpcUrl, contract, peerIds, now = Date.now() }) {
  const [chainId, blockNumber] = await Promise.all([
    rpc(rpcUrl, 'eth_chainId'),
    rpc(rpcUrl, 'eth_blockNumber')
  ])
  const block = await rpc(rpcUrl, 'eth_getBlockByNumber', [blockNumber, false])

  const locks = new Map()
  for (const peerId of peerIds) {
    const data = LOCK_OF_SELECTOR + toHex32(peerIdHash(peerId))
    const result = await rpc(rpcUrl, 'eth_call', [{ to: contract, data }, 'latest'])
    const lock = decodeLockOf(result)
    // An untouched mapping slot is zero: no bond, so leave it out of the
    // snapshot and let the policy answer `root stake missing`. A slashed bond
    // keeps its entry even when the arbiter took every wei.
    if (lock.units === 0 && lock.lockUntilMs === 0 && !lock.slashed) continue
    locks.set(peerId, lock)
  }

  return {
    sourceRef: {
      chainId: Number(BigInt(chainId)),
      blockNumber: Number(BigInt(blockNumber)),
      blockHash: block?.hash ?? null,
      contract
    },
    capturedAtMs: now,
    locks
  }
}

/** Read a single lock without pinning a snapshot. */
export async function readEvmLock ({ rpcUrl, contract, peerId }) {
  const data = LOCK_OF_SELECTOR + toHex32(peerIdHash(peerId))
  return decodeLockOf(await rpc(rpcUrl, 'eth_call', [{ to: contract, data }, 'latest']))
}
