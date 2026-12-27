/**
 * Submission gate: unit tests, one local experiment run, and a check that the
 * committed canonical results file still records a full pass.
 *
 * Usage: npm run verify
 * Does not replace results/experiment-run-canonical.json.
 */

import { spawnSync } from 'child_process'
import { readFileSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function run (command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`[verify] ${command} ${args.join(' ')} exited ${result.status}`)
    process.exit(result.status ?? 1)
  }
}

run('npm', ['test'])
run('node', ['packages/experiments/runner.js'])

const canonicalPath = resolve(root, 'results/experiment-run-canonical.json')
const canonical = JSON.parse(readFileSync(canonicalPath, 'utf8'))
const ids = (canonical.scenarios ?? []).map(s => s.id)
if (
  canonical.summary?.allPassed !== true
  || canonical.scenarios?.length < 32
  || !ids.includes('06-issuance-flood')
  || !ids.includes('07-root-allowlist')
  || !ids.includes('08-transitive-issuance')
  || !ids.includes('09-chain-disclosure')
  || !ids.includes('10-identity-continuity')
  || !ids.includes('11-capability-score')
  || !ids.includes('12-redacted-chain')
  || !ids.includes('13-zk-chain')
  || !ids.includes('14-revocation-eclipse')
  || !ids.includes('15-issuance-work')
  || !ids.includes('16-wan-revocation-delay')
  || !ids.includes('17-revocation-drop')
  || !ids.includes('18-issuance-cost')
  || !ids.includes('19-stake-gate')
  || !ids.includes('20-stake-sample')
  || !ids.includes('21-slash-evidence')
  || !ids.includes('23-arbiter-threshold')
  || !ids.includes('24-challenge-adjudication')
  || !ids.includes('25-multisig-adjudication')
  || !ids.includes('26-reviewer-stake')
  || !ids.includes('27-escalated-review')
  || !ids.includes('28-appeal-window')
  || !ids.includes('29-stake-public-multisig')
  || !ids.includes('30-registry-draw')
  || !ids.includes('31-stake-public-draw')
  || !ids.includes('32-independent-referees')
) {
  console.error('[verify] results/experiment-run-canonical.json is missing the pass including 06 through 32 (scenarios 22 and 29 are appended by `npm run experiment:stake:public` and `npm run experiment:stake:public:multisig`)')
  process.exit(1)
}

console.log(`[verify] canonical ${canonical.runId} allPassed=true (${canonical.mode}, ${canonical.scenarios.length} scenarios)`)
