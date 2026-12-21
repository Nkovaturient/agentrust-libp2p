/**
 * Verifier-side WAN revocation delay sample.
 *
 * Env:
 *   AGENTRUST_WAN_DIAL — public issuer multiaddr (/ip4|/ip6 ... /ws)
 *
 * Writes results/experiment-run-<timestamp>.json and prints the scenario object.
 * Does not append the canonical file.
 */

import { writeFileSync, mkdirSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { measureWanRevocationDelay } from '../packages/node/src/wanSample.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dialAddr = process.env.AGENTRUST_WAN_DIAL

if (!dialAddr) {
  console.error('AGENTRUST_WAN_DIAL is required (public issuer multiaddr)')
  process.exit(1)
}

const startedAt = new Date()
const runId = startedAt.toISOString().replace(/[:.]/g, '-').replace(/Z$/, 'Z')

let scenario
try {
  scenario = await measureWanRevocationDelay({ dialAddr })
} catch (err) {
  console.error(`[wan] sample failed: ${err.message ?? err}`)
  process.exit(1)
}

const payload = {
  runId,
  mode: 'wan',
  nodeVersion: process.version,
  startedAt: startedAt.toISOString(),
  finishedAt: new Date().toISOString(),
  scenarios: [scenario],
  summary: {
    total: 1,
    passed: scenario.result.passed ? 1 : 0,
    failed: scenario.result.passed ? 0 : 1,
    allPassed: scenario.result.passed === true,
    finishedAt: new Date().toISOString()
  }
}

const outDir = resolve(root, 'results')
mkdirSync(outDir, { recursive: true })
const outPath = resolve(outDir, `experiment-run-${runId}.json`)
writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n')

console.log(JSON.stringify(scenario, null, 2))
console.log(`[wan] wrote ${outPath}`)

if (!scenario.result.passed) process.exit(1)
