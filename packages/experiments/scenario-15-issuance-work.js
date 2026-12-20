/**
 * Scenario 15 — opt-in issuance work with a short-lived issuer challenge.
 *
 * The subject finds a nonce bound to the issuer Peer ID, subject Peer ID,
 * action, and challenge. Missing, wrong-subject, stale, and wrong-issuer
 * work are rejected before signing. Default is off. 8 bits is a smoke test.
 */

import { generateKeyPair } from '@libp2p/crypto/keys'
import { peerIdFromPrivateKey } from '@libp2p/peer-id'
import { TrustManager } from '@agentrust/trust'
import { findWorkNonce } from '@agentrust/trust/work'

const ACTION = 'relay:forward'
const BITS = 8

async function freshPeerId () {
  const key = await generateKeyPair('Ed25519')
  return peerIdFromPrivateKey(key).toString()
}

function reasonOf (err) {
  return err?.message ?? String(err)
}

export async function runScenario15 ({ issuer }) {
  const prevBits = process.env.AGENTRUST_ISSUE_WORK_BITS
  const prevMs = process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS
  process.env.AGENTRUST_ISSUE_WORK_BITS = String(BITS)
  process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = '30000'

  try {
    const subject = await freshPeerId()
    const stranger = await freshPeerId()
    const otherKey = await generateKeyPair('Ed25519')
    const otherIssuer = new TrustManager({
      peerId: peerIdFromPrivateKey(otherKey).toString(),
      privateKey: otherKey,
      libp2p: null
    })
    const verifier = new TrustManager({
      peerId: await freshPeerId(),
      privateKey: await generateKeyPair('Ed25519'),
      libp2p: null
    })

    let missingRejected = false
    try {
      await issuer.trustManager.issue({
        subjectPeerId: subject,
        action: ACTION,
        delegatable: false
      })
    } catch (err) {
      missingRejected = reasonOf(err) === 'issuance work missing'
    }

    const challenge = issuer.trustManager.createWorkChallenge()
    let wrongSubjectRejected = false
    try {
      await issuer.trustManager.issue({
        subjectPeerId: subject,
        action: ACTION,
        workChallenge: challenge,
        workNonce: findWorkNonce({
          issuerPeerId: issuer.peerId,
          subjectPeerId: stranger,
          action: ACTION,
          challenge,
          bits: BITS
        }),
        delegatable: false
      })
    } catch (err) {
      wrongSubjectRejected = reasonOf(err) === 'issuance work invalid'
    }

    process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = '1'
    const staleChallenge = issuer.trustManager.createWorkChallenge()
    await new Promise(resolve => setTimeout(resolve, 5))
    let staleChallengeRejected = false
    try {
      await issuer.trustManager.issue({
        subjectPeerId: subject,
        action: ACTION,
        workChallenge: staleChallenge,
        workNonce: findWorkNonce({
          issuerPeerId: issuer.peerId,
          subjectPeerId: subject,
          action: ACTION,
          challenge: staleChallenge,
          bits: BITS
        }),
        delegatable: false
      })
    } catch (err) {
      staleChallengeRejected = reasonOf(err) === 'issuance work invalid'
    }
    process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = '30000'

    const live = issuer.trustManager.createWorkChallenge()
    let wrongIssuerRejected = false
    try {
      await issuer.trustManager.issue({
        subjectPeerId: subject,
        action: ACTION,
        workChallenge: live,
        workNonce: findWorkNonce({
          issuerPeerId: otherIssuer.peerId,
          subjectPeerId: subject,
          action: ACTION,
          challenge: live,
          bits: BITS
        }),
        delegatable: false
      })
    } catch (err) {
      wrongIssuerRejected = reasonOf(err) === 'issuance work invalid'
    }

    const nonce = findWorkNonce({
      issuerPeerId: issuer.peerId,
      subjectPeerId: subject,
      action: ACTION,
      challenge: live,
      bits: BITS
    })
    const chain = await issuer.trustManager.issue({
      subjectPeerId: subject,
      action: ACTION,
      workChallenge: live,
      workNonce: nonce,
      delegatable: false
    })
    const valid = await verifier.verify({ chain, claimedSubject: subject })
    const validAccepted = valid.valid === true
      && chain[0].workNonce === nonce
      && chain[0].workChallenge === live

    delete process.env.AGENTRUST_ISSUE_WORK_BITS
    const plain = await otherIssuer.issue({
      subjectPeerId: subject,
      action: ACTION,
      delegatable: false
    })
    process.env.AGENTRUST_ISSUE_WORK_BITS = String(BITS)
    const noWork = await verifier.verify({ chain: plain, claimedSubject: subject })
    const verifierRejectedNoWork = noWork.valid === false
      && noWork.reason === 'issuance work invalid'

    const passed = missingRejected
      && wrongSubjectRejected
      && staleChallengeRejected
      && wrongIssuerRejected
      && validAccepted
      && verifierRejectedNoWork

    return {
      id: '15-issuance-work',
      result: {
        passed,
        reason: passed
          ? 'issuer required a live subject-and-issuer-bound challenge before signing; missing, wrong-subject, stale, and wrong-issuer work were rejected; verify rejected a token without work when the policy was on; 8 bits is a smoke-test constant, not economic Sybil resistance'
          : `missing=${missingRejected} wrongSubject=${wrongSubjectRejected} stale=${staleChallengeRejected} wrongIssuer=${wrongIssuerRejected} valid=${validAccepted} noWork=${verifierRejectedNoWork}`
      },
      metrics: {
        missingRejected,
        wrongSubjectRejected,
        staleChallengeRejected,
        wrongIssuerRejected,
        validAccepted,
        verifierRejectedNoWork,
        workBits: BITS
      }
    }
  } finally {
    if (prevBits === undefined) delete process.env.AGENTRUST_ISSUE_WORK_BITS
    else process.env.AGENTRUST_ISSUE_WORK_BITS = prevBits
    if (prevMs === undefined) delete process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS
    else process.env.AGENTRUST_ISSUE_WORK_CHALLENGE_MS = prevMs
  }
}
