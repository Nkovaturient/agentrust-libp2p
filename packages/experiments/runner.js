/**
 * runner.js
 * AgentTrust — Experiment orchestrator.
 *
 * Runs scenarios against five agents and writes structured JSON to results/.
 * Local mode runs 01–15 and 17–19, plus 21. Docker mode keeps 01–05 (issuer-process env and
 * verifier allowlist cannot be toggled mid-suite over HTTP without new routes).
 *
 * Modes (AGENTRUST_MODE):
 *   local   (default) five in-process libp2p nodes on 127.0.0.1
 *   docker  five containers driven through their HTTP control API
 *           (set BOOTSTRAP/ISSUER/DELEGATEE/VERIFIER/ATTACKER_CONTROL_URL)
 *
 * Usage:
 *   node packages/experiments/runner.js
 *
 * Output:
 *   results/experiment-run-<timestamp>.json
 *   (override the directory with AGENTRUST_RESULTS_DIR)
 */

import { writeFileSync, mkdirSync } from 'fs'
import { resolve, dirname }         from 'path'
import { fileURLToPath }            from 'url'

import { createLocalAgents }        from './lib/localFactory.js'
import { createDockerAgents }       from './lib/remoteFactory.js'
import { runScenario01 }            from './scenario-01-delegation-chain.js'
import { runScenario02 }            from './scenario-02-revocation-timing.js'
import { runScenario03 }            from './scenario-03-sybil-probe.js'
import { runScenario04 }            from './scenario-04-multihop-chain.js'
import { runScenario05 }            from './scenario-05-concurrent-revocation.js'
import { runScenario06 }            from './scenario-06-issuance-flood.js'
import { runScenario07 }            from './scenario-07-root-allowlist.js'
import { runScenario08 }            from './scenario-08-transitive-issuance.js'
import { runScenario09 }            from './scenario-09-chain-disclosure.js'
import { runScenario10 }            from './scenario-10-identity-continuity.js'
import { runScenario11 }            from './scenario-11-capability-score.js'
import { runScenario12 }            from './scenario-12-redacted-chain.js'
import { runScenario13 }            from './scenario-13-zk-chain.js'
import { runScenario14 }            from './scenario-14-revocation-eclipse.js'
import { runScenario15 }            from './scenario-15-issuance-work.js'
import { runScenario17 }            from './scenario-17-revocation-drop.js'
import { runScenario18 }            from './scenario-18-issuance-cost.js'
import { runScenario19 }            from './scenario-19-stake-gate.js'
import { runScenario21 }            from './scenario-21-slash-evidence.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

const MODES = {
  local: createLocalAgents,
  docker: createDockerAgents
}

async function main () {
  const mode = process.env.AGENTRUST_MODE ?? 'local'
  const createAgents = MODES[mode]
  if (!createAgents) throw new Error(`Unknown AGENTRUST_MODE '${mode}' (expected: ${Object.keys(MODES).join(', ')})`)

  console.log('\n╔══════════════════════════════════════════════╗')
  console.log('║  AgentTrust — Experiment Runner              ║')
  console.log('║  Track 4 · libp2p Resilient Networking 2026  ║')
  console.log('╚══════════════════════════════════════════════╝\n')

  const runId      = new Date().toISOString().replace(/[:.]/g, '-')
  const resultsDir = process.env.AGENTRUST_RESULTS_DIR ?? resolve(__dirname, '../../results')
  mkdirSync(resultsDir, { recursive: true })

  console.log(`── Starting agents (mode: ${mode}) ───────────────`)
  const { agents, stop } = await createAgents()
  const { issuer, delegatee, verifier, attacker } = agents

  const suite = {
    runId,
    mode,
    startedAt:   new Date().toISOString(),
    environment: { nodeVersion: process.version, meshNodes: Object.keys(agents).length },
    scenarios:   [],
    summary:     null
  }

  const scenarios = [
    ['01: Delegation Chain',        () => runScenario01({ issuer, delegatee, verifier })],
    ['02: Revocation Timing',       () => runScenario02({ issuer, delegatee, verifier })],
    ['03: Sybil Probe',             () => runScenario03({ issuer, delegatee, verifier, attacker })],
    ['04: Chain Integrity',         () => runScenario04({ issuer, delegatee, verifier })],
    ['05: Concurrent Revocation',   () => runScenario05({ issuer, delegatee, verifier })]
  ]
  // Scenarios 06–15 and 17 stay local. Scenario 16 is the separate public-path(aws ec2 instance) run.
  if (mode === 'local') {
    scenarios.push(['06: Issuance Flood', () => runScenario06({ issuer })])
    scenarios.push(['07: Root Allowlist', () => runScenario07({ issuer, delegatee, verifier })])
    scenarios.push(['08: Transitive Issuance', () => runScenario08({ issuer, delegatee, attacker })])
    scenarios.push(['09: Chain Disclosure', () => runScenario09({ issuer, delegatee, verifier })])
    scenarios.push(['10: Identity Continuity', () => runScenario10({ issuer, delegatee, verifier, attacker })])
    scenarios.push(['11: Capability Score', () => runScenario11({ issuer, delegatee, verifier, attacker })])
    scenarios.push(['12: Redacted Chain', () => runScenario12({ issuer, delegatee, verifier })])
    scenarios.push(['13: Hidden Chain Proof', () => runScenario13({ issuer, delegatee, verifier, attacker })])
    scenarios.push(['14: Revocation Eclipse', () => runScenario14({ issuer, verifier, attacker })])
    scenarios.push(['15: Issuance Work', () => runScenario15({ issuer })])
    scenarios.push(['17: Revocation Drop', () => runScenario17({ issuer, verifier })])
    scenarios.push(['18: Issuance Cost', () => runScenario18()])
    scenarios.push(['19: Stake Gate', () => runScenario19()])
    scenarios.push(['21: Slash Evidence', () => runScenario21()])
  }

  for (const [title, run] of scenarios) {
    console.log(`\n── Running Scenario ${title} ──`)
    suite.scenarios.push(await run())
  }

  const passed = suite.scenarios.filter(s => s.result?.passed).length
  const total  = suite.scenarios.length

  suite.summary = {
    total,
    passed,
    failed:      total - passed,
    allPassed:   passed === total,
    finishedAt:  new Date().toISOString()
  }

  for (const s of suite.scenarios) {
    console.log(`${s.result.passed ? 'PASS' : 'FAIL'}  ${s.id} — ${s.result.reason}`)
  }
  console.log(`\nResults: ${passed}/${total} scenarios passed`)

  const outPath = resolve(resultsDir, `experiment-run-${runId}.json`)
  writeFileSync(outPath, JSON.stringify(suite, null, 2))
  console.log(`[Runner] Results written to: ${outPath}`)

  await stop()
  console.log('[Runner] Done.')

  process.exit(suite.summary.allPassed ? 0 : 1)
}

main().catch(err => {
  console.error('[Runner] Fatal error:', err)
  process.exit(1)
})
