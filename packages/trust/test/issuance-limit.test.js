/**
 * Issuer-local issue() rate limit. Default off; env enables it.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'

async function freshSubject () {
  const key = await generateKeyPair('Ed25519')
  return peerIdFromPrivateKey(key).toString()
}

describe('TrustManager issue rate limit', () => {
  const prevLimit = process.env.AGENTRUST_ISSUE_LIMIT
  const prevWindow = process.env.AGENTRUST_ISSUE_WINDOW_MS

  afterEach(() => {
    if (prevLimit === undefined) delete process.env.AGENTRUST_ISSUE_LIMIT
    else process.env.AGENTRUST_ISSUE_LIMIT = prevLimit
    if (prevWindow === undefined) delete process.env.AGENTRUST_ISSUE_WINDOW_MS
    else process.env.AGENTRUST_ISSUE_WINDOW_MS = prevWindow
  })

  test('eleven issue() calls with limit 10: first ten return a token, eleventh rejects', async () => {
    process.env.AGENTRUST_ISSUE_LIMIT = '10'
    process.env.AGENTRUST_ISSUE_WINDOW_MS = '60000'

    const issuerKey = await generateKeyPair('Ed25519')
    const issuerPeerId = peerIdFromPrivateKey(issuerKey).toString()
    const manager = new TrustManager({ peerId: issuerPeerId, privateKey: issuerKey, libp2p: null })

    for (let i = 0; i < 10; i++) {
      const chain = await manager.issue({
        subjectPeerId: await freshSubject(),
        action: 'relay:forward',
        delegatable: false
      })
      expect(Array.isArray(chain)).toBe(true)
      expect(chain).toHaveLength(1)
      expect(chain[0].tokenId).toBeTruthy()
    }

    await expect(manager.issue({
      subjectPeerId: await freshSubject(),
      action: 'relay:forward',
      delegatable: false
    })).rejects.toThrow('issuance limit exceeded')
  })
})
