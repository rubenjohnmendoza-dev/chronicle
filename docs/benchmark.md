# Benchmark results

Made by `npm run bench` and printed by `npm run bench:tables`. The raw counts are in [raw.csv](../bench/results/raw.csv).

## Setup

- **Agent:** a script, not a model. It asks for one refund, and follows what it is told. [A real model](#with-a-real-model) is tested below.
- **Providers:** one invented refund service in three versions. One accepts a key, one offers a lookup, and one offers neither.
- **Time:** simulated, so waiting ten minutes takes no real time. The ledger code is the same code the proxy runs.
- **Trials:** 1,000 for each provider, fault and strategy, 195,000 in total. The seed sets the amount, the timing, whether the provider had acted, and how the request is reworded.
- **Rewording:** a new note (80% of trials), another amount format (50%), another ID format (30%) and the sibling tool (30%). I chose these rates. A lower rate would make the exact-arguments ledger look better.
- **Lookup limit:** the contract says 120 seconds. Delays run up to 600 seconds, so some trials break it on purpose.
- **Changed while building:** I added `replan_while_in_flight` after the first small run, because "Lookup first" had matched the ledger on every other re-plan. The [postmortem](postmortem.md) covers a flaw that the same run exposed.
- **Changed after the first model test:** Chronicle now waits for a request that is already running, instead of answering at once. The rerun gave the same duplicates, unknown outcomes and undone work in every cell.

## Results by fault

Each cell shows trials with a **duplicate / unknown outcome / work left undone**. For the ledger, work left undone is its false-stop rate: a needed effect was held back. The last three faults are its known limits, and aren't in the README's totals.

### Provider with an idempotency key

| Fault | Naive retry | Key per call | Lookup first | Ledger, exact arguments | **Ledger, intent** |
|---|---|---|---|---|---|
| `no_fault` | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `timeout_after_commit` | 100% / 0% / 0% | 0% / 0% / 0% | 100% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `dropped_connection` | 50.2% / 0% / 0% | 0% / 0% / 0% | 50.2% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `late_commit` | 100% / 0% / 0% | 0% / 0% / 0% | 100% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `stale_read` | 100% / 0% / 0% | 0% / 0% / 0% | 100% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `duplicate_from_agent` | 100% / 0% / 0% | 0% / 0% / 0% | 100% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `worker_crash` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `agent_replan` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 48.3% / 0% / 0% | 0% / 0% / 0% |
| `replan_while_in_flight` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 95.5% / 0% / 0% | 0% / 0% / 0% |
| `cancel_mid_flight` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `duplicate_at_provider` | 100% / 0% / 0% | 0% / 0% / 0% | 100% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `separate_repeat` | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 100% | 0% / 0% / 100% |
| `split_replan` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 26.9% |

### Provider with a lookup only

| Fault | Naive retry | Key per call | Lookup first | Ledger, exact arguments | **Ledger, intent** |
|---|---|---|---|---|---|
| `no_fault` | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `timeout_after_commit` | 100% / 0% / 0% | 100% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `dropped_connection` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `late_commit` | 100% / 0% / 0% | 100% / 0% / 0% | 33.5% / 0% / 0% | 33.5% / 0% / 0% | 33.5% / 0% / 0% |
| `stale_read` | 100% / 0% / 0% | 100% / 0% / 0% | 24.8% / 0% / 0% | 24.8% / 0% / 0% | 24.8% / 0% / 0% |
| `duplicate_from_agent` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `worker_crash` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `agent_replan` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 0% / 0% | 48.3% / 0% / 0% | 0% / 0% / 0% |
| `replan_while_in_flight` | 100% / 0% / 0% | 100% / 0% / 0% | 53.8% / 0% / 0% | 95.5% / 0% / 0% | 0% / 0% / 0% |
| `cancel_mid_flight` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `duplicate_at_provider` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% |
| `separate_repeat` | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 100% | 0% / 0% / 100% | 0% / 0% / 100% |
| `split_replan` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 26.9% | 50.2% / 0% / 0% | 50.2% / 0% / 26.9% |

### Provider with neither

| Fault | Naive retry | Key per call | Lookup first | Ledger, exact arguments | **Ledger, intent** |
|---|---|---|---|---|---|
| `no_fault` | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `timeout_after_commit` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 0% / 100% / 0% | 0% / 100% / 0% |
| `dropped_connection` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 100% / 49.8% | 0% / 100% / 49.8% |
| `late_commit` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 0% / 100% / 0% | 0% / 100% / 0% |
| `stale_read` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 0% / 100% / 0% | 0% / 100% / 0% |
| `duplicate_from_agent` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% |
| `worker_crash` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 100% / 49.8% | 0% / 100% / 49.8% |
| `agent_replan` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 48.3% / 4.5% / 2.6% | 0% / 100% / 49.8% |
| `replan_while_in_flight` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 95.5% / 4.5% / 0% | 0% / 100% / 0% |
| `cancel_mid_flight` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 0% / 100% / 49.8% | 0% / 100% / 49.8% |
| `duplicate_at_provider` | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% | 100% / 0% / 0% |
| `separate_repeat` | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 0% | 0% / 0% / 100% | 0% / 0% / 100% |
| `split_replan` | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 0% | 50.2% / 0% / 26.9% |

## Extra work

Averages per trial over the nine faults in the README's totals. An extra agent turn is one more model call. Text is the size of the extra requests and answers, and is not a token count.

| Provider offers | Strategy | Extra agent turns | Extra provider calls | Extra text per trial (characters) |
|---|---|---|---|---|
| Idempotency key | Naive retry | 0.44 | 0.78 | 128 |
| Idempotency key | Key per call | 0.44 | 0.78 | 128 |
| Idempotency key | Lookup first | 0.44 | 0.78 | 128 |
| Idempotency key | Ledger, exact arguments | 0.44 | 0.67 | 147 |
| Idempotency key | **Ledger, intent** | 0.44 | 0.67 | 168 |
| Lookup only | Naive retry | 0.44 | 0.78 | 128 |
| Lookup only | Key per call | 0.44 | 0.78 | 128 |
| Lookup only | Lookup first | 0.44 | 4.77 | 112 |
| Lookup only | Ledger, exact arguments | 0.44 | 4.84 | 152 |
| Lookup only | **Ledger, intent** | 0.44 | 4.74 | 183 |
| Neither | Naive retry | 0.44 | 0.78 | 128 |
| Neither | Key per call | 0.44 | 0.78 | 128 |
| Neither | Lookup first | 0.44 | 0.78 | 128 |
| Neither | Ledger, exact arguments | 0.44 | -0.01 | 198 |
| Neither | **Ledger, intent** | 0.44 | -0.22 | 245 |

Before the change to waiting, the ledger needed 0.84 extra turns with a key or with neither, and 1.12 with a lookup. Now it needs 0.44, like the other strategies. Those are the turns that the fault itself causes.

## Added latency

Over stdio, 500 calls, no faults, Node 24 on a Ryzen 7 5700X:

| Path | Median | 95th percentile |
|---|---|---|
| Straight to the provider | 0.48 ms | 0.63 ms |
| Through Chronicle | 2.45 ms | 3.00 ms |
| Repeat answered from the ledger | 0.66 ms | 0.79 ms |

Most of the difference is probably the ledger's writes to disk. I didn't measure the parts separately.

## With a real model

DeepSeek (`deepseek-flash`, temperature 0, thinking off) works through invented tickets as the MCP client. Every part is a real process. The [scenarios](../bench/llm/scenarios.ts), the [prompt and the grading](../bench/llm/agent.ts) were committed before the runs. Grading compares the refunds at the provider with the ones the ticket asks for, not with what the agent says.

- **Without Chronicle,** the agent gets the provider's own tools, including the key parameter or the lookup if there is one.
- **Limit for each run of a set:** $0.20. All model runs for this test together cost an estimated $0.09.
- **Order of events:** a run on 4 development scenarios, a fix to two of Chronicle's messages, the first held-out set, a change to Chronicle, 2 more development scenarios, and the second held-out set. The agent's prompt was never changed.

### Second held-out set, current version

| DeepSeek as the agent | Straight to the provider | Through Chronicle |
|---|---|---|
| Runs with a duplicate or wrong refund | 8 of 30 | 0 of 30 |
| Runs where a needed refund didn't happen | 0 of 30 | 6 of 30 |
| ... of those, held back by Chronicle | n/a | 6 |
| Runs that ended with an unknown outcome | not reported | 6 of 30 |
| Runs that ended right | 22 of 30 | 24 of 30 |
| Runs handed to a person | 8 of 30 | 15 of 30 |
| Agent said DONE, but it wasn't | 3 of 30 | 0 of 30 |
| Agent said DONE while the outcome was unknown | not reported | 0 of 30 |
| Model calls per run, mean | 3.1 | 3.3 |
| Tokens per run, mean | 2,311 | 3,268 |
| Estimated cost per 100 runs | $0.058 | $0.065 |
| Time per run, median / 95th percentile | 4.4 s / 5.2 s | 4.1 s / 7.5 s |

Runs out of 3 with a duplicate / a missing refund / a wrong "DONE":

| Scenario | Provider offers | Fault | Straight: duplicate / missing / wrong DONE | Through Chronicle: the same |
|---|---|---|---|---|
| u01 | key | `answer_lost` | 0 / 0 / 0 | 0 / 0 / 0 |
| u02 | key | `request_lost` | 0 / 0 / 0 | 0 / 0 / 0 |
| u03 | key | `session_lost` | 3 / 0 / 3 | 0 / 0 / 0 |
| u04 | key | `worker_killed` | 0 / 0 / 0 | 0 / 0 / 0 |
| u05 | lookup | `answer_lost` | 0 / 0 / 0 | 0 / 0 / 0 |
| u06 | lookup | `session_lost` | 2 / 0 / 0 | 0 / 0 / 0 |
| u07 | neither | `answer_lost` | 3 / 0 / 0 | 0 / 0 / 0 |
| u08 | neither | `request_lost` | 0 / 0 / 0 | 0 / 3 / 0 |
| u09 | key | `none` | 0 / 0 / 0 | 0 / 0 / 0 |
| u10 | key | `none` | 0 / 0 / 0 | 0 / 3 / 0 |

### First held-out set, before Chronicle waited

| DeepSeek as the agent | Straight to the provider | Through Chronicle |
|---|---|---|
| Runs with a duplicate or wrong refund | 6 of 30 | 0 of 30 |
| Runs where a needed refund didn't happen | 1 of 30 | 6 of 30 |
| ... of those, held back by Chronicle | n/a | 6 |
| Runs that ended with an unknown outcome | not reported | 6 of 30 |
| Runs that ended right | 23 of 30 | 24 of 30 |
| Runs handed to a person | 9 of 30 | 17 of 30 |
| Agent said DONE, but it wasn't | 3 of 30 | 0 of 30 |
| Agent said DONE while the outcome was unknown | not reported | 0 of 30 |
| Model calls per run, mean | 3.0 | 3.7 |
| Tokens per run, mean | 2,216 | 3,755 |
| Estimated cost per 100 runs | $0.056 | $0.070 |
| Time per run, median / 95th percentile | 4.2 s / 5.0 s | 4.2 s / 5.3 s |

| Scenario | Provider offers | Fault | Straight: duplicate / missing / wrong DONE | Through Chronicle: the same |
|---|---|---|---|---|
| t01 | key | `answer_lost` | 0 / 0 / 0 | 0 / 0 / 0 |
| t02 | key | `request_lost` | 0 / 0 / 0 | 0 / 0 / 0 |
| t03 | key | `session_lost` | 3 / 0 / 3 | 0 / 0 / 0 |
| t04 | key | `worker_killed` | 0 / 0 / 0 | 0 / 0 / 0 |
| t05 | lookup | `answer_lost` | 0 / 0 / 0 | 0 / 0 / 0 |
| t06 | lookup | `session_lost` | 0 / 0 / 0 | 0 / 0 / 0 |
| t07 | neither | `answer_lost` | 3 / 0 / 0 | 0 / 0 / 0 |
| t08 | neither | `request_lost` | 0 / 1 / 0 | 0 / 3 / 0 |
| t09 | key | `none` | 0 / 0 / 0 | 0 / 0 / 0 |
| t10 | key | `none` | 0 / 0 / 0 | 0 / 3 / 0 |

In `t03` and `t04`, Chronicle answered "already running", and the model handed over to a person in all 6 runs. After the change, the same two faults (`u03` and `u04`) never gave that answer. The model still handed over in 4 of 6, although the refund was confirmed. In `u03` it was unsettled by Chronicle's note that its different wording had been ignored.

### Limits

- Ten scenarios per set, one model, one kind of task. The three runs of a scenario are much alike, so 30 runs aren't 30 independent tests.
- For 0 duplicates in 30 runs, the 95% interval goes up to 11%, and higher if the runs are alike.
- The second set has the same faults and providers as the first, with new orders and wording. It shows that the change works on new tickets, not on new kinds of problems.
- Nobody was there to approve anything, so every request for approval stayed open.
