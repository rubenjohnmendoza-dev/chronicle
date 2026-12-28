# Benchmark results

Made by `npm run bench` and printed by `npm run bench:tables`. The raw counts are in [raw.csv](../bench/results/raw.csv).

## Setup

- **Agent:** a script, not a model. It asks for one refund, and follows what it is told.
- **Providers:** one invented refund service in three versions. One accepts a key, one offers a lookup, and one offers neither.
- **Time:** simulated, so waiting ten minutes takes no real time. The ledger code is the same code the proxy runs.
- **Trials:** 1,000 for each provider, fault and strategy, 195,000 in total. The seed sets the amount, the timing, whether the provider had acted, and how the request is reworded.
- **Rewording:** a new note (80% of trials), another amount format (50%), another ID format (30%) and the sibling tool (30%). I chose these rates. A lower rate would make the exact-arguments ledger look better.
- **Lookup limit:** the contract says 120 seconds. Delays run up to 600 seconds, so some trials break it on purpose.
- **Changed while building:** I added `replan_while_in_flight` after the first small run, because "Lookup first" had matched the ledger on every other re-plan. The [postmortem](postmortem.md) covers a flaw that the same run exposed.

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
| Idempotency key | Ledger, exact arguments | 0.72 | 0.67 | 217 |
| Idempotency key | **Ledger, intent** | 0.84 | 0.67 | 271 |
| Lookup only | Naive retry | 0.44 | 0.78 | 128 |
| Lookup only | Key per call | 0.44 | 0.78 | 128 |
| Lookup only | Lookup first | 0.44 | 4.77 | 112 |
| Lookup only | Ledger, exact arguments | 0.84 | 4.80 | 253 |
| Lookup only | **Ledger, intent** | 1.12 | 4.69 | 359 |
| Neither | Naive retry | 0.44 | 0.78 | 128 |
| Neither | Key per call | 0.44 | 0.78 | 128 |
| Neither | Lookup first | 0.44 | 0.78 | 128 |
| Neither | Ledger, exact arguments | 0.72 | -0.01 | 256 |
| Neither | **Ledger, intent** | 0.84 | -0.22 | 325 |

The ledger needs more turns because it answers "already running" instead of sending again. In the simulation the agent then waits 30 seconds and asks once more.

## Added latency

Over stdio, 500 calls, no faults, Node 24 on a Ryzen 7 5700X:

| Path | Median | 95th percentile |
|---|---|---|
| Straight to the provider | 0.48 ms | 0.63 ms |
| Through Chronicle | 2.42 ms | 3.07 ms |
| Repeat answered from the ledger | 0.66 ms | 0.80 ms |

Most of the difference is probably the ledger's writes to disk. I didn't measure the parts separately.
