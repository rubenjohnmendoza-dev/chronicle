# Chronicle v2: intent-bound effect safety for MCP

An AI agent refunds a customer. The refund goes through, but the answer is lost. The agent plans again, words the request differently, and refunds the customer a second time.

Chronicle is a small proxy between an agent and an MCP server. It recognises the second request as the **same business intention**, even with a new call ID and new wording, and doesn't send it again. When nobody can tell whether the first one worked, it stops and asks a person.

This repository has two parts:

1. **A census** of 150 open-source MCP repositories: what do write tools offer a caller whose answer was lost?
2. **A ledger**, as a working MCP proxy, compared with four simpler strategies under 12 faults.

## Main results

- **Only 12 of 678 write tools (1.8%) in the random sample accept an idempotency key.** Ten of those 12 don't declare that they are idempotent, so the annotation doesn't help an agent find them.
- **Most write tools (85%) sit next to a tool that could look the record up.** That is an upper bound, and it makes lookup the recovery route that matters most.
- **The annotations that exist are mostly accurate.** The gap is that they are missing.
- **With a provider that accepts keys, the ledger caused 0 duplicates in 9,000 simulated faults.** A key per call caused 2,506.
- **With no key and no lookup, it also caused 0, but 89% of those trials ended with a person having to check.** That is the price of not guessing.
- **It doesn't make effects "exactly once".** See [what it can't do](#what-it-cant-do).

## How it works

```mermaid
flowchart LR
  A[Agent] -->|tools/call, any wording, any call ID| P[Chronicle proxy]
  P --> I[Work out the intent:<br/>tenant, actor, family,<br/>resource, amount]
  I --> L[(Ledger<br/>SQLite)]
  L -->|already done| R[Return the first outcome]
  L -->|already running| W[Say so, send nothing]
  L -->|new| D[Record, then send]
  L -->|outcome unknown| Q{What does the<br/>provider offer?}
  Q -->|key| K[Resend with the same key]
  Q -->|lookup| S[Look it up. Resend only after<br/>the provider's time limit]
  Q -->|neither| H[Stop. A person checks]
  D --> M[MCP server]
  K --> M
  S --> M
  O[Operator command] --> L
```

- **The identity is declared, not guessed.** A contract file lists which arguments identify each write, how to normalise them, and a time window. `120.5` and `"120.50"` are the same amount. The note isn't part of the identity. Two tools that do the same job share a family.
- **The send is written to disk before it leaves,** so a crash can't hide that a request may have gone out.
- **Retries send the original arguments with the original key,** not the agent's new wording. The agent is told which of its changes were ignored.
- **"Not found" isn't proof.** A lookup permits a resend only after the time limit that the contract states for that provider. With no limit stated, it never does.
- **A second, identical effect needs a person.** The approval covers one tool, one exact set of arguments, one caller and one use, and it expires 15 minutes after the agent asked. It uses MCP elicitation if the client supports it, and an operator command if not.
- **Tools that aren't in the contract are blocked.**

Actor means the account the agent works for, not the session. Two agents with different actor names don't share intents.

## Census

| Write tools that... | Random sample, tools (95% CI) | Repositories with at least one | 30 most-starred, tools (95% CI) | Repositories with at least one |
|---|---|---|---|---|
| accepts an idempotency key | 12 of 678, 1.8% (0.6%–3.2%) | 6 of 51 | 14 of 1156, 1.2% (0.4%–1.9%) | 4 of 21 |
| has a lookup tool (upper bound) | 579 of 678, 85.4% (76.4%–91.1%) | 41 of 51 | 1058 of 1156, 91.5% (72.7%–96.7%) | 18 of 21 |
| has an undo tool | 143 of 678, 21.1% (15.0%–24.9%) | 18 of 51 | 320 of 1156, 27.7% (16.2%–34.0%) | 14 of 21 |
| has neither key nor lookup | 98 of 678, 14.4% (8.9%–23.3%) | 24 of 51 | 98 of 1156, 8.5% (3.4%–27.4%) | 14 of 21 |
| has any annotation | 341 of 678, 50.3% (18.5%–71.0%) | 19 of 51 | 764 of 1156, 66.1% (13.9%–94.0%) | 13 of 21 |
| declares idempotentHint | 76 of 678, 11.2% (4.4%–23.6%) | 15 of 51 | 667 of 1156, 57.7% (4.3%–88.8%) | 10 of 21 |
| claims idempotentHint: true | 44 of 678, 6.5% (2.1%–14.0%) | 11 of 51 | 370 of 1156, 32.0% (1.7%–50.1%) | 8 of 21 |
| declares destructiveHint | 218 of 678, 32.1% (15.5%–53.5%) | 19 of 51 | 731 of 1156, 63.2% (11.2%–92.1%) | 12 of 21 |

Listed on 28 December 2026: 108,612 servers in the [official MCP registry](https://registry.modelcontextprotocol.io), pointing to 47,297 GitHub repositories. 29,109 were eligible. The random sample is 120 of them, and 92 of the 120 had tools that could be extracted. The 30 most-starred are reported separately, because one repository (PostHog) has 52% of that group's write tools.

- **Method:** set and committed [before sampling](census/METHOD.md). Source was read as text at a pinned commit. No sampled server was installed or run, except the official reference servers in the controlled runs below.
- **Rules checked by reading:** the write rule was right for 28 of the 30 tools it flagged and found 28 of 30. Lookup was right for 36 of 41, so it runs high. Undo found only 7 of 11, so it runs low.
- **`idempotentHint: true`:** I read 103 of the 414 claims, including all 44 in the random sample. The source supported 98, and 5 couldn't be settled. None was contradicted.
- **Seven tools that remove or reset something claim `destructiveHint: false`,** which the specification reserves for changes that only add.
- **Controlled runs:** 11 write tools in the official memory and filesystem servers were each called twice. All nine idempotency claims held.
- **Data:** [tools.csv](census/data/tools.csv), [sample.csv](census/data/sample.csv), [every reading](census/data/review.csv), [rule checks](census/data/validation.csv), [controlled runs](census/data/controlled.csv) and [summary.json](census/data/summary.json)

The readings and checks were done by an AI model (Claude), not by a person.

## Benchmark

| Provider offers | Strategy | Trials with a duplicate (95% CI) | Unknown outcome | Work left undone | Finished correctly without a person |
|---|---|---|---|---|---|
| Idempotency key | Naive retry | 7,008 of 9,000, 77.9% (77.0–78.7%) | 0% | 0% | 22.1% |
| Idempotency key | Key per call | 2,506 of 9,000, 27.8% (26.9–28.8%) | 0% | 0% | 72.2% |
| Idempotency key | Lookup first | 7,008 of 9,000, 77.9% (77.0–78.7%) | 0% | 0% | 22.1% |
| Idempotency key | Ledger, exact arguments | 1,438 of 9,000, 16.0% (15.2–16.7%) | 0% | 0% | 84.0% |
| Idempotency key | **Ledger, intent** | 0 of 9,000, 0% (0.0–0.04%) | 0% | 0% | 100% |
| Lookup only | Naive retry | 7,008 of 9,000, 77.9% (77.0–78.7%) | 0% | 0% | 22.1% |
| Lookup only | Key per call | 7,008 of 9,000, 77.9% (77.0–78.7%) | 0% | 0% | 22.1% |
| Lookup only | Lookup first | 2,121 of 9,000, 23.6% (22.7–24.5%) | 0% | 0% | 76.4% |
| Lookup only | Ledger, exact arguments | 2,021 of 9,000, 22.5% (21.6–23.3%) | 0% | 0% | 77.5% |
| Lookup only | **Ledger, intent** | 583 of 9,000, 6.5% (6.0–7.0%) | 0% | 0% | 93.5% |
| Neither | Naive retry | 7,008 of 9,000, 77.9% (77.0–78.7%) | 0% | 0% | 22.1% |
| Neither | Key per call | 7,008 of 9,000, 77.9% (77.0–78.7%) | 0% | 0% | 22.1% |
| Neither | Lookup first | 7,008 of 9,000, 77.9% (77.0–78.7%) | 0% | 0% | 22.1% |
| Neither | Ledger, exact arguments | 1,438 of 9,000, 16.0% (15.2–16.7%) | 67.7% | 16.9% | 16.4% |
| Neither | **Ledger, intent** | 0 of 9,000, 0% (0.0–0.04%) | 88.9% | 22.1% | 11.1% |

Nine faults, 1,000 trials each, with equal weight. Every strategy gets the same scenarios. "Lookup first" checks before every write and waits as long as the ledger does, so it is a fair opponent.

| Fault | What happens |
|---|---|
| `timeout_after_commit` | The provider acts, and no answer comes |
| `dropped_connection` | The connection breaks. Half the time the provider had already acted |
| `late_commit` | The provider acts 5 seconds to 10 minutes later |
| `stale_read` | The provider acts, but the record stays invisible for 1 second to 10 minutes |
| `duplicate_from_agent` | The same request arrives twice at once |
| `worker_crash` | The worker dies after sending, and the agent asks again with a new call ID |
| `agent_replan` | The agent gives up and asks again in other words, with a new call ID |
| `replan_while_in_flight` | The same, while the first request is still on its way |
| `cancel_mid_flight` | The agent cancels, then asks again |

**Where the ledger helps, and where it doesn't:**

- **Declared fields are what catch re-plans.** The same ledger, using a hash of all the arguments, let through 48% of `agent_replan` trials.
- **On a lookup-only provider, looking first is as good for most single faults.** The ledger adds something when copies arrive together, or when the first request is still in flight, because it remembers that something was sent.
- **The remaining 6.5% on lookup-only providers comes entirely from providers that took longer than their stated limit.** No client can fix that without a key.
- **A durable workflow engine keeps its call IDs through a crash.** It would do better on `worker_crash` than "Key per call" does here.

**Cost:** the proxy adds 1.9 ms per call at the median and 2.5 ms at the 95th percentile, over 500 calls on one PC. Extra agent turns and text are in the [full results](docs/benchmark.md). Real model tokens: [TBD], because the simulated agent follows a script.

## What it can't do

These three cases are in the benchmark so that the results can't hide them:

| Case | What happens |
|---|---|
| `duplicate_at_provider`: the network delivers one request to the provider twice | Duplicate every time, unless the provider accepts a key |
| `separate_repeat`: two identical refunds are both intended | The second is always held back until a person approves it |
| `split_replan`: the agent splits one refund into two halves | Different amounts, so the ledger doesn't connect them to the first. It overpaid in 50% of trials. When the halves were equal, it merged them and underpaid in 27% |

Also:

- **The result depends on the provider.** Keys must be honoured for as long as the contract says, and lookups must respect the stated limit. Chronicle can't check either.
- **The contract can be wrong.** If it leaves out a field that matters, two different intentions become one.
- **The faults are simulated and I chose how often they vary.** The intervals describe those simulations, not how often this happens in real use.
- **One proxy, one upstream server, one SQLite file.** It hasn't been run in production.
- **Lookup recovery can take minutes.** Many clients stop waiting before that. The agent's next call then continues the recovery.
- **The census reads source with rules.** It can miss unusual code. Parameters couldn't be read for 68 of the 678 write tools in the random sample, although their text was searched for keys.

## Who did what first

This project builds on known ideas. Durable engines such as [Temporal](https://docs.temporal.io/activity-definition#idempotency) and [Cloudflare Workflows](https://developers.cloudflare.com/workflows/build/rules-of-workflows/) handle crash recovery and long waits, and both tell you to make each step idempotent yourself. Chronicle doesn't replace them.

| Work | What it already showed |
|---|---|
| [Rubicon](https://zenodo.org/records/23362959) | After a failure, agents write a new call instead of repeating the old one, so ordinary idempotency misses the duplicate |
| [Agent Recovery Gone Wrong](https://arxiv.org/abs/2611.31554) | Identity from call content catches many repeats but can also block needed writes. Tested on recorded runs, not live |
| [LIMBO](https://arxiv.org/abs/2609.29095) | Checking alone can't give exactly-once when a request may arrive late. Keys help most |
| [SafeRetry-Bench](https://arxiv.org/abs/2612.22975) | How models use keys and record lookups |
| [Verified Tool Calls](https://arxiv.org/abs/2608.02645) | A wrapper with checks and keys reduces duplicates |
| [Atomix](https://arxiv.org/abs/2602.14849), [Cordon](https://arxiv.org/abs/2606.17573) | Transactions for agent tools |
| [When Neither Side Confirms](https://arxiv.org/abs/2611.02527) | A 1,000-repository study of confirmation for destructive MCP tools |
| [Registry random draw](https://arxiv.org/abs/2609.10962) | 58.8% of tools in a random registry sample have no annotations |
| [mcp-retry-safe](https://github.com/ogdevhq/mcp-retry-safe) | Replay for MCP servers, using a key that the client supplies |

MCP has no general rule for retries. A proposal to add request keys ([SEP-3182](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3182)) was closed without being merged, and the [question is still open](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/3394).

**What this adds,** as far as I found: a census of what write tools offer for *recovery*, and a running ledger that uses declared business fields, tested against a hash of all arguments, with what it wrongly holds back counted as well.

## Run it

Needs Node 24 or later. The census also needs Python 3.13 and [uv](https://docs.astral.sh/uv/).

```sh
npm ci --ignore-scripts
npm run demo        # the refund story, in real processes
npm test            # 61 tests
npm run mutate      # breaks 63 safeguards one at a time
npm run bench       # 195,000 trials, about 15 seconds
```

To put it in front of your own server, copy [the example contract](examples/refunds.contract.json) and start:

```sh
node src/proxy.ts --contract examples/refunds.contract.json --ledger ledger.db
```

To repeat the census, run `python frame.py`, `python sample.py`, `uv run python extract.py`, `python classify.py` and `python report.py` in `census/`. The registry changes daily, so a new listing gives a new sample. `data/frame.csv` holds the one used here.

## Tests

61 tests pass, including one that kills the proxy after the provider has acted. A script then breaks 63 safeguards one at a time, among them the intent hash, the duplicate check, the resend rules and the approval binding. A test catches every one. Tests also check that the tables in this README match the data.

## Business impact

| Metric | Before | After | How measured |
|---|---|---|---|
| Time spent finding and reversing duplicates | [TBD] | [TBD] | Needs a real team's baseline |

## More

- [Threat model](docs/threat-model.md)
- [Handover guide for operations](docs/handover-guide.md)
- [Full benchmark results](docs/benchmark.md)
- [Case study](case-studies/04-chronicle-intent-bound-effects.md)
- [Postmortem](docs/postmortem.md)
- [60-second demo script](docs/demo-script.md)
