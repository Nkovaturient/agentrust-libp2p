# AgentTrust in plain words

One page, no jargon. What this is, what was tested, what it proved, and what it did not.
The measured numbers behind every claim are in `results/experiment-run-canonical.json`
(32 of 32 checks pass) and in the paper's §6.

## What we built

A way for a machine to show it was **given permission**, and a way to **punish a machine that
lies about it**.

| Layer | Everyday comparison | What it gave us |
|---|---|---|
| Permission slips | A signed note from a friend, who was signed for by another friend | A note cannot be forged, edited, or used for something it does not say. A chain of 8 hops works; a 9th is refused |
| Cancelling a slip | A lost-key notice passed around the village | Once the notice arrives, the slip is refused. A middleman can sit on the notice; in a split village the slip still works until the halves meet |
| Cost to get a slip | Chores before you are given one | A rate limit, a list of approved issuers, and a small puzzle (about 54 ms of work) that makes mass sign-ups annoying |
| Money behind a claim | A guard who must leave a deposit | A claim can be challenged, the deposit forfeited, and an issuer caught signing two contradicting notes is slashed |
| Who decides a dispute | A jury, a bench above it, and an appeal | Two of three must agree; a split sends the case to a larger fresh panel; the verdict waits for an appeal; and the panel is now picked **after** the dispute starts, from a pool anyone may join |

## What the numbers say

**Proved.** Permission cannot be faked. Cancellation works when the message arrives. Lying has a
price. A captured two-of-three can no longer settle alone. A disputed verdict is not final in one
step. The same contract has been run on a public testnet, not only on a private chain — including
the pool and the draw after the verdict.

**Not proved.**

- **The judges are not yet independent.** The pool lets strangers join, the draw now runs on a
  public testnet, and one run has referees who paid their own bond with the deployer funding none of
  them — but that run still sits on one machine driven by one script. Nobody outside has run the
  referee tool yet, so the committee is still, in practice, one person.
- **A majority can still win.** Buy enough bonds in the pool and the draw can land on your side.
- **Whoever controls the block can lean the draw.** The pick uses block randomness, not a
  tamper-proof lottery.
- **Scale is untested.** Small numbers, few machines, one test network.

## Are we on the right track?

Yes, and the reason is the pattern rather than the counts:

1. **Every weakness found became the next thing built.** "A captured two-of-three wins" led to the
   bigger panel. "The verdict is final at once" led to the appeal window. "The panel is chosen in
   advance, and one wallet paid for all of it" led to the pool and the draw after the verdict.
2. **No claim exists without a run behind it.** Nothing in the paper is asserted without a
   recorded check, and every limit is written down next to the number it qualifies.
3. **The remaining gap is visible on the page.** One wallet funding every voter is the exact thing
   still unproven, and it is named as such — not hidden.

## Where we are heading

1. **Real independence.** Referees joining with their own money on their own machines, not keys a
   script generated. That is the true test of the whole story.
2. **A draw nobody can lean on.** Replace block randomness with something a single block-control
   party cannot bias.
3. **Size.** Many issuers, many disputes, real wait times, and a cost line that is measured rather
   than guessed.

In one sentence: *we built a permission system that can be audited and a dispute system that can be
punished; what remains is proving the judges are not all the same person.*

## Check it yourself

```bash
npm test              # 62 tests
npm run verify        # one local run + the 32-row canonical gate
node scripts/referee.mjs status   # a referee's own key and bond, against a deployed contract
```

The GitHub Pages site has a **Referee** section: connect a wallet on Base Sepolia, join the pool with
your own bond, vote if you are drawn, and settle. The round is opened by the maintainer locally with
`npm run experiment:referee:open`, which writes `docs/referee.json`; the page reads that file and
never sees a key. Nothing runs on GitHub Pages itself and no CI is needed.

Where things live: `paper/Agentrust-Libp2p.md` (§6 is the measured section),
`docs/STATUS.md` (what is done and what is open), `docs/SCENARIO-32-DESIGN.md` (the newest step),
`contracts/src/StakeLock.sol` (the dispute contract).
