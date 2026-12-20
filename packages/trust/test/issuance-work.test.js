/**
 * Opt-in issuance work bound to subject, issuer, and a short-lived challenge.
 * Default off. AGENTRUST_ISSUE_WORK_BITS enables it.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '../src/TrustManager.js'
import { findWorkNonce } from '../src/work.js'

async function party () {
  const privateKey = await generateKeyPair('Ed25519')
  return { peerId: peerIdFromPrivateKey(privateKey).toString(), privateKey }
}

function manager (who) {
  return new TrustManager({ peerId: who.peerId, privateKey: who.privateKey, libp2p: null })
}

describe('TrustManager issuance work', () => {
  const prevBits = process.env.AGENTRUST_ISSUE_WORK_BITS
  const prevChallengeMs = process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS

  afterEach(() => {
    if (prevBits === undefined) delete process.env.AGENTRUST_ISSUE_WORK_BITS
    else process.env.AGENTRUST_ISSUE_WORK_BITS = prevBits
    if (prevChallengeMs === undefined) delete process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS
    else process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = prevChallengeMs
  })

  test('policy off: issue without a nonce or challenge still returns a token', async () => {
    delete process.env.AGENTRUST_ISSUE_WORK_BITS
    const issuer = await party()
    const subject = await party()
    const chain = await manager(issuer).issue({
      subjectPeerId: subject.peerId,
      action: 'relay:forward',
      delegatable: false
    })
    expect(chain).toHaveLength(1)
    expect(chain[0].workNonce).toBeUndefined()
    expect(chain[0].workChallenge).toBeUndefined()
  })

  test('policy on: missing work, wrong binding, stale challenge, and valid path', async () => {
    process.env.AGENTRUST_ISSUE_WORK_BITS = '8'
    process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = '30000'

    const issuer = await party()
    const otherIssuer = await party()
    const subject = await party()
    const stranger = await party()
    const action = 'relay:forward'
    const issuerTm = manager(issuer)
    const otherTm = manager(otherIssuer)
    const verifier = manager(await party())

    await expect(issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      delegatable: false
    })).rejects.toThrow('issuance work missing')

    const challenge = issuerTm.createWorkChallenge()
    await expect(issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      workChallenge: challenge,
      delegatable: false
    })).rejects.toThrow('issuance work missing')

    const wrongSubjectNonce = findWorkNonce({
      issuerPeerId: issuer.peerId,
      subjectPeerId: stranger.peerId,
      action,
      challenge,
      bits: 8
    })
    await expect(issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      workChallenge: challenge,
      workNonce: wrongSubjectNonce,
      delegatable: false
    })).rejects.toThrow('issuance work invalid')

    const wrongIssuerNonce = findWorkNonce({
      issuerPeerId: otherIssuer.peerId,
      subjectPeerId: subject.peerId,
      action,
      challenge,
      bits: 8
    })
    await expect(issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      workChallenge: challenge,
      workNonce: wrongIssuerNonce,
      delegatable: false
    })).rejects.toThrow('issuance work invalid')

    const wrongChallengeNonce = findWorkNonce({
      issuerPeerId: issuer.peerId,
      subjectPeerId: subject.peerId,
      action,
      challenge: 'not-this-challenge',
      bits: 8
    })
    await expect(issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      workChallenge: challenge,
      workNonce: wrongChallengeNonce,
      delegatable: false
    })).rejects.toThrow('issuance work invalid')

    await expect(issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      workChallenge: 'unknown-challenge',
      workNonce: findWorkNonce({
        issuerPeerId: issuer.peerId,
        subjectPeerId: subject.peerId,
        action,
        challenge: 'unknown-challenge',
        bits: 8
      }),
      delegatable: false
    })).rejects.toThrow('issuance work invalid')

    process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = '1'
    const shortLived = issuerTm.createWorkChallenge()
    await new Promise(resolve => setTimeout(resolve, 5))
    const staleNonce = findWorkNonce({
      issuerPeerId: issuer.peerId,
      subjectPeerId: subject.peerId,
      action,
      challenge: shortLived,
      bits: 8
    })
    await expect(issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      workChallenge: shortLived,
      workNonce: staleNonce,
      delegatable: false
    })).rejects.toThrow('issuance work invalid')
    process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = '30000'

    const live = issuerTm.createWorkChallenge()
    const nonce = findWorkNonce({
      issuerPeerId: issuer.peerId,
      subjectPeerId: subject.peerId,
      action,
      challenge: live,
      bits: 8
    })
    const chain = await issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      workChallenge: live,
      workNonce: nonce,
      delegatable: false
    })
    expect(chain[0].workNonce).toBe(nonce)
    expect(chain[0].workChallenge).toBe(live)

    await expect(issuerTm.issue({
      subjectPeerId: subject.peerId,
      action,
      workChallenge: live,
      workNonce: nonce,
      delegatable: false
    })).rejects.toThrow('issuance work invalid')

    const accepted = await verifier.verify({ chain, claimedSubject: subject.peerId })
    expect(accepted.valid).toBe(true)

    delete process.env.AGENTRUST_ISSUE_WORK_BITS
    const plain = await otherTm.issue({
      subjectPeerId: subject.peerId,
      action,
      delegatable: false
    })
    const plainOk = await verifier.verify({ chain: plain, claimedSubject: subject.peerId })
    expect(plainOk.valid).toBe(true)

    process.env.AGENTRUST_ISSUE_WORK_BITS = '8'
    const noWork = await verifier.verify({ chain: plain, claimedSubject: subject.peerId })
    expect(noWork.valid).toBe(false)
    expect(noWork.reason).toMatch(/issuance work invalid/)
  })
})
