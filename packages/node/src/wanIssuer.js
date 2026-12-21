/**
 * WAN sample issuer process.
 *
 * Env:
 *   LISTEN_ADDR    — e.g. /ip4/0.0.0.0/tcp/9001/ws
 *   ANNOUNCE_ADDR  — public dial multiaddr, e.g. /ip4/<public-ip>/tcp/9001/ws
 */

import { startWanIssuer } from './wanSample.js'

const listenAddr = process.env.LISTEN_ADDR ?? '/ip4/0.0.0.0/tcp/9001/ws'
const announceAddr = process.env.ANNOUNCE_ADDR

if (!announceAddr) {
  console.error('ANNOUNCE_ADDR is required (public /ip4|/ip6 ... /ws multiaddr)')
  process.exit(1)
}

let issuer
try {
  issuer = await startWanIssuer({
    listenAddr,
    announceAddrs: [announceAddr]
  })
} catch (err) {
  console.error(`[wan-issuer] ${err.message ?? err}`)
  process.exit(1)
}

console.log(`[wan-issuer] PeerID: ${issuer.peerId}`)
console.log(`[wan-issuer] listen: ${listenAddr}`)
console.log(`[wan-issuer] announce: ${announceAddr}`)
console.log(`PEER_ID=${issuer.peerId}`)
console.log(`DIAL=${announceAddr}`)

const shutdown = async () => {
  await issuer.stop()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
