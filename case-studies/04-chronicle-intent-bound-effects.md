# Case study: stopping an AI agent from doing the same thing twice

Date: 28 December 2026

I directed this project with Claude Code. I set the question, the limits and what counted as done. Claude Code wrote and tested the code, ran the census and read the sampled tools. DeepSeek labelled part of the census a second time.

## Problem

An agent sends a refund and the answer is lost. It plans again and sends another request with a new ID and new wording. To the provider, that is a new refund.

Usual protection works on the *call*: the same ID is only applied once. A new plan has a new ID, so the protection misses it.

An operations lead would ask:

1. How often do the tools we connect to protect us from this?
2. Can we stop it without changing those tools?
3. What will it hold back by mistake?

## Constraints

- No claim of "exactly once". That depends on the provider.
- No new workflow engine. Temporal and Cloudflare Workflows already do that job.
- Read untrusted code, never run it.
- Invented data only. Every number must come from a run.

## Approach

1. **Read the prior work first.** Several 2026 papers already describe the problem, and one had tested content-based identity on recorded runs. That narrowed the claim and gave me the baseline to beat: a hash of all the arguments.
2. **Measure the tools.** I set the method, then drew 120 random repositories and the 30 most-starred from the official MCP registry.
3. **Build the smallest thing that could work.** A proxy, a contract file and one SQLite file.
4. **Compare it fairly.** Five strategies, three kinds of provider, the same 1,000 scenarios for each fault.
5. **Include the cases it should fail.** Three of the 12 faults are there for that.
6. **Break it on purpose.** A script removes one safeguard at a time and checks that a test notices.
7. **Get a second opinion.** Another model labelled part of the census without seeing the first labels, and acted as a real agent through the proxy.

## Architecture

The agent talks to Chronicle as if it were the MCP server. Chronicle works out the intent from declared fields, checks the ledger in one transaction, and then sends, replays, waits, or stops for a person. The [README](../README.md#how-it-works) has the diagram.

## Security & observability

- **Access:** tenant and actor come from the contract, never from the agent. Tools that aren't listed are blocked.
- **Approval:** bound to one tool, exact arguments, one caller and one use.
- **Logging:** every call, send, outcome, approval and human decision is stored with its time. `ops.ts show` prints it.
- **Not covered:** the log isn't protected against someone who can edit the file. The [threat model](../docs/threat-model.md) lists the rest.

## Results

**Census:** 14 of 680 write tools (2.1%, 95% interval 0.7–3.8%) in the random sample accept a key. 85% have a possible lookup next to them. 15% have neither.

**Second labeller:** DeepSeek labelled 166 tools blind and agreed with 288 of 320 labels (90%). It was right in 15 of the 32 disagreements. That led to 54 corrections, and moved the main figure from 1.8% to 2.1%.

**Benchmark:** share of 9,000 simulated faults that caused a duplicate:

| Provider offers | Naive retry | Key per call | Lookup first | Ledger, exact arguments | Ledger, intent |
|---|---|---|---|---|---|
| Idempotency key | 77.9% | 27.8% | 77.9% | 16.0% | **0%** |
| Lookup only | 77.9% | 77.9% | 23.6% | 22.5% | **6.5%** |
| Neither | 77.9% | 77.9% | 77.9% | 16.0% | **0%**, but 88.9% need a person |

**A real model:** DeepSeek as the agent, 10 held-out scenarios, three runs each:

| Metric | Without Chronicle | With Chronicle |
|---|---|---|
| Runs with a duplicate refund | 8 of 30 | **0 of 30** |
| Runs where a needed refund was missing | 0 of 30 | **6 of 30** |
| Runs handed to a person | 8 of 30 | 15 of 30 |
| Agent said DONE, but it wasn't | 3 of 30 | 0 of 30 |
| Tokens per run | 2,311 | 3,268 |
| Median time per call, measured separately | 0.48 ms | 2.45 ms |

This is a second held-out set. The first gave 6 and 0 duplicates, and led to a change in Chronicle. Time saved isn't measured, because that needs a real team's baseline.

**Tests:** 69 pass. 67 of 67 sabotaged versions were caught.

## What it holds back by mistake

- **Two identical refunds that are both intended:** the second always waits for a person.
- **A provider with neither key nor lookup:** in 22% of trials the refund had never happened, and it waited for a person too.

## Lessons learned

- **The provider decides most of the result.** The same ledger gave 0% or 6.5% duplicates depending on what the provider offers. Asking vendors for idempotency keys is worth more than any proxy.
- **Simple often wins.** With a good lookup, checking before each write matched the ledger on seven of the nine faults.
- **My first design was worse than doing nothing clever** in one case. The [postmortem](../docs/postmortem.md) explains it.
- **Read the odd results before publishing them.** 74 apparent false annotations were all mistakes in my rules.
- **A second labeller was worth it.** I had read a tool that always refuses and still counted it as one that accepts a key.
- **What a tool says matters as much as what it does.** When Chronicle answered "already running", the model gave up. Waiting quietly worked better.

## Handover notes

- **For operations:** the [guide](../docs/handover-guide.md) covers unknown outcomes and approvals.
- **Most important habit:** check unknown outcomes in the provider's own system, every day.
- **Before real use:** agree the identity fields with the people who do the work, get the provider's key and lookup limits in writing, and test it with your own model and tasks. None of these has been done.

## Links

- Code and data: [README](../README.md)
- Full results: [benchmark](../docs/benchmark.md)
- Demo: [60-second script](../docs/demo-script.md)
