/**
 * Fixed two-signature chain proved with o1js.
 * The intermediate public key is a private input.
 * These keys are Pasta-curve keys, not libp2p Ed25519 Peer IDs.
 */

import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { Cache, Field, Poseidon, PublicKey, Signature, Struct, ZkProgram } from 'o1js'

const HiddenChainStatement = Struct({
  root: PublicKey,
  subject: PublicKey,
  action: Field,
  revoked0: Field,
  revoked1: Field
})

function tokenMessage (issuer, subject, action, tokenId, parentId) {
  return Poseidon.hash([
    issuer.x,
    issuer.isOdd.toField(),
    subject.x,
    subject.isOdd.toField(),
    action,
    tokenId,
    parentId
  ])
}

const HiddenChain = ZkProgram({
  name: 'agentrust-hidden-chain',
  publicInput: HiddenChainStatement,
  methods: {
    proveChain: {
      privateInputs: [PublicKey, Signature, Signature, Field, Field],
      async method (pub, middle, sig0, sig1, tokenId0, tokenId1) {
        tokenId0.assertNotEquals(Field(0), 'empty token id')
        tokenId1.assertNotEquals(Field(0), 'empty token id')
        tokenId0.assertNotEquals(pub.revoked0, 'revoked token')
        tokenId0.assertNotEquals(pub.revoked1, 'revoked token')
        tokenId1.assertNotEquals(pub.revoked0, 'revoked token')
        tokenId1.assertNotEquals(pub.revoked1, 'revoked token')

        const msg0 = tokenMessage(pub.root, middle, pub.action, tokenId0, Field(0))
        sig0.verify(pub.root, [msg0]).assertTrue('invalid root signature')

        const msg1 = tokenMessage(middle, pub.subject, pub.action, tokenId1, tokenId0)
        sig1.verify(middle, [msg1]).assertTrue('invalid delegation signature')
      }
    }
  }
})

const cacheDir = resolve(dirname(fileURLToPath(import.meta.url)), '../.zk-cache')
let compiling = null

function compile () {
  if (!compiling) {
    compiling = HiddenChain.compile({ cache: Cache.FileSystem(cacheDir) })
  }
  return compiling
}

export async function proveHiddenChain ({
  root,
  middle,
  subject,
  action,
  tokenId0,
  tokenId1,
  revoked0,
  revoked1
}) {
  await compile()
  const publicInput = new HiddenChainStatement({
    root: root.toPublicKey(),
    subject: subject.toPublicKey(),
    action,
    revoked0,
    revoked1
  })
  const middleKey = middle.toPublicKey()
  const sig0 = Signature.create(root, [tokenMessage(publicInput.root, middleKey, action, tokenId0, Field(0))])
  const sig1 = Signature.create(middle, [tokenMessage(middleKey, publicInput.subject, action, tokenId1, tokenId0)])
  const { proof } = await HiddenChain.proveChain(publicInput, middleKey, sig0, sig1, tokenId0, tokenId1)
  return { proof, publicInput }
}

export function middleKeyHidden (proof, middle) {
  return !proof.toJSON().publicInput.includes(middle.toPublicKey().x.toString())
}

export async function verifyHiddenChain ({ proof, trustedRoots, subject, action, revoked0, revoked1 }) {
  await compile()
  const ok = await HiddenChain.verify(proof)
  if (!ok) return false
  const pub = proof.publicInput
  if (!pub.action.equals(action).toBoolean()) return false
  if (!pub.subject.equals(subject).toBoolean()) return false
  if (!pub.revoked0.equals(revoked0).toBoolean()) return false
  if (!pub.revoked1.equals(revoked1).toBoolean()) return false
  return trustedRoots.some(root => pub.root.equals(root).toBoolean())
}

export async function proofFromJSON (json) {
  await compile()
  return HiddenChain.Proof.fromJSON(json)
}
