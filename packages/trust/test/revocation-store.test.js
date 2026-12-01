/**
 * Append-only JSONL revocation log. First tokenId wins. Corrupt lines are skipped.
 */

import { mkdtempSync, readFileSync, rmSync, appendFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { createRevocationEvent, createRevocationRegistry } from '../src/revocation.js'

describe('revocation JSONL store', () => {
  let dir

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentrust-revocation-store-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  test('reloads a recorded event and ignores a second record of the same token', async () => {
    const storePath = join(dir, 'revocations.jsonl')
    const revokerKey = await generateKeyPair('Ed25519')
    const revokerPeerId = peerIdFromPrivateKey(revokerKey).toString()
    const event = await createRevocationEvent({
      tokenId: 'token-1',
      revokerPeerId,
      revokerKey,
      reason: 'store'
    })

    const first = createRevocationRegistry({ storePath })
    expect(first.record(event)).toBe(true)
    expect(first.record(event)).toBe(false)

    const lines = readFileSync(storePath, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1)

    const reloaded = createRevocationRegistry({ storePath })
    expect(reloaded.isRevoked('token-1')).toBe(true)
    expect(reloaded.getEvent('token-1').signature).toBe(event.signature)
    expect(reloaded.allEvents()).toHaveLength(1)
  })

  test('skips a corrupt line and keeps the valid event', async () => {
    const storePath = join(dir, 'revocations.jsonl')
    const revokerKey = await generateKeyPair('Ed25519')
    const revokerPeerId = peerIdFromPrivateKey(revokerKey).toString()
    const event = await createRevocationEvent({
      tokenId: 'token-2',
      revokerPeerId,
      revokerKey
    })

    const registry = createRevocationRegistry({ storePath })
    registry.record(event)
    appendFileSync(storePath, '{not-json\n')

    const reloaded = createRevocationRegistry({ storePath })
    expect(reloaded.isRevoked('token-2')).toBe(true)
    expect(reloaded.size()).toBe(1)
  })
})
