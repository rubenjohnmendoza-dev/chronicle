# Postmortem: four mistakes that the checks caught

Date: 28 December 2026 | Project: Chronicle v2

## Context

I was building the ledger and the census at the same time. Both gave clear first results. Each was wrong in two places. A second model, as labeller and as agent, found the last two.

## What failed

**1. The ledger kept sending after a cancel.** In the first small benchmark run, the ledger did *worse* than naive retry when an agent split one refund into two: 60 duplicates in 60 trials, against 34.

**2. The census nearly accused 74 tools of lying.** The rules flagged 74 write tools that claim to be read-only.

**3. A tool that always refuses was counted as one that accepts a key.** My first census said that 12 of 678 write tools accept a key. One of the 12 is a stub. Four other keyed tools in the whole sample had been missed.

**4. The model gave up when Chronicle said "already running".** In the first held-out test, 6 of 30 runs were handed to a person, although Chronicle would have finished them by itself about a second later.

## How I diagnosed it

1. In the split case, the agent cancels the first request and plans again. The proxy treated the cancel as "stop listening" and kept resending the original in the background, so it completed a refund that the agent had given up on.
2. I read all 74 tools. None was a shipped tool that changes a stored record. `get_heart_rate` matched the verb "rate", `*-prepare` tools only validate, and one was a test fixture.
3. DeepSeek labelled the same tools without seeing my labels, and said that one server's tools "always refuse". The source agreed. I had seen that line in an earlier reading and passed over it. Checking the rest of that server showed that my rule didn't know the verb "manage", so it had marked tools that delete accounts as reads.
4. The answers showed it. The model repeated Chronicle's own words: the request was "in flight", so a person should look.

## Options considered

| Option for the cancel | Pros | Cons |
|---|---|---|
| Keep resending | The first request finishes | Acts after being told to stop |
| Drop the operation | Simple | Forgets that a request may have gone out |
| **Send nothing new, but keep the record** | Respects the cancel and still blocks repeats | More outcomes start as unknown |

## Decision and trade-offs

- After a cancel, nothing new is sent. The operation is marked unknown, and the next request with the same intent recovers it.
- Every contradiction between a rule and an annotation is read before it is counted.
- The census corrections are in their own file, and the raw agreement stays as it was.
- Chronicle now waits for the running request, up to a limit, and then replays or recovers it. A call can take longer. In return the agent has nothing to misread.

## Fix

The split case fell to the same rate as naive retry (50%). It isn't solved, and the README says so. A test and a sabotage check now cover the cancel. The 74 labels were corrected, with a reason for each, in [review.csv](../census/data/review.csv). The second labeller led to [54 corrections](../census/data/corrections.csv), and the main figure is now 14 of 680 (2.1%).

Waiting was tested on ten new scenarios. Hand-overs went from 17 to 15 of 30, and the extra tokens from 69% to 41%. Two things didn't improve: 6 of 30 runs still held back a needed refund, and the model still asked for a person in some runs that had already been confirmed.

## What I would do differently

- Write the cases that should hurt the design first. The benchmark found this flaw only because I had included one.
- Test the rules on tools with annotations before looking at any totals.
- Check the tools that a rule calls "read" as carefully as the ones it calls "write".
- Try a real model before finishing the messages. A script never misunderstands them.

## Evidence

- [Benchmark results](benchmark.md), [sabotage script](../test/mutate.ts), [census method and its changes](../census/METHOD.md), [disagreements](../census/data/disagreements.csv), [model runs](benchmark.md#with-a-real-model)
