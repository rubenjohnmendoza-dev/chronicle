# Postmortem: two mistakes that the checks caught

Date: 28 December 2026 | Project: Chronicle v2

## Context

I was building the ledger and the census at the same time. Both gave clear first results. Both were wrong in one place.

## What failed

**1. The ledger kept sending after a cancel.** In the first small benchmark run, the ledger did *worse* than naive retry when an agent split one refund into two: 60 duplicates in 60 trials, against 34.

**2. The census nearly accused 74 tools of lying.** The rules flagged 74 write tools that claim to be read-only.

## How I diagnosed it

1. In the split case, the agent cancels the first request and plans again. The proxy treated the cancel as "stop listening" and kept resending the original in the background, so it completed a refund that the agent had given up on.
2. I read all 74 tools. None was a shipped tool that changes a stored record. `get_heart_rate` matched the verb "rate", `*-prepare` tools only validate, and one was a test fixture.

## Options considered

| Option for the cancel | Pros | Cons |
|---|---|---|
| Keep resending | The first request finishes | Acts after being told to stop |
| Drop the operation | Simple | Forgets that a request may have gone out |
| **Send nothing new, but keep the record** | Respects the cancel and still blocks repeats | More outcomes start as unknown |

## Decision and trade-offs

- After a cancel, nothing new is sent. The operation is marked unknown, and the next request with the same intent recovers it.
- Every contradiction between a rule and an annotation is read before it is counted.

## Fix

The split case fell to the same rate as naive retry (50%). It isn't solved, and the README says so. A test and a sabotage check now cover the cancel. The 74 labels were corrected, with a reason for each, in [review.csv](../census/data/review.csv).

## What I would do differently

- Write the cases that should hurt the design first. The benchmark found this flaw only because I had included one.
- Test the rules on tools with annotations before looking at any totals.

## Evidence

- [Benchmark results](benchmark.md), [sabotage script](../test/mutate.ts), [census method and its changes](../census/METHOD.md)
