import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { wilson } from "../bench/run.ts";
import { llmByScenario, llmTable, loadRuns } from "../bench/llm/table.ts";
import { agreement, byFault, census, cost, summary } from "../bench/table.ts";
import { BOUND_MS } from "../bench/contracts.ts";
import { FAULTS, KINDS, rng, trial, type Fault, type Strategy } from "../bench/sim.ts";
import type { Kind } from "../bench/provider.ts";

const N = 40;
async function tally(s: Strategy, k: Kind, f: Fault) {
  let dup = 0, short = 0, unknown = 0;
  for (let i = 0; i < N; i++) { const t = await trial(s, k, f, 9_000 + i); if (t.excess > 0) dup++; if (t.short) short++; if (t.unknown) unknown++; }
  return { dup, short, unknown };
}

test("the benchmark can see duplicates: naive retry repeats every committed timeout", async () => {
  for (const k of KINDS) assert.equal((await tally("naive_retry", k, "timeout_after_commit")).dup, N);
});

test("the same seed gives the same trial", async () => {
  assert.deepEqual(await trial("intent_ledger", "lookup", "agent_replan", 7), await trial("intent_ledger", "lookup", "agent_replan", 7));
});

test("nothing goes wrong when nothing is broken", async () => {
  for (const k of KINDS) for (const s of ["naive_retry", "per_call_key", "lookup_only", "exact_args_ledger", "intent_ledger"] as const) assert.deepEqual(await tally(s, k, "no_fault"), { dup: 0, short: 0, unknown: 0 });
});

test("intent ledger: no duplicates where the provider can support it", async () => {
  const exempt: Record<Kind, Fault[]> = { key: ["split_replan"], lookup: ["split_replan", "late_commit", "stale_read", "duplicate_at_provider"], none: ["split_replan", "duplicate_at_provider"] };
  for (const k of KINDS) for (const f of FAULTS) if (!exempt[k].includes(f)) assert.equal((await tally("intent_ledger", k, f)).dup, 0, `${k} ${f}`);
});

test("known limits really fail, so the results can't hide them", async () => {
  assert.equal((await tally("intent_ledger", "none", "duplicate_at_provider")).dup, N);
  assert.equal((await tally("intent_ledger", "key", "separate_repeat")).short, N);
  assert.ok((await tally("intent_ledger", "key", "split_replan")).dup > 0);
  assert.ok((await tally("intent_ledger", "lookup", "late_commit")).dup > 0);
});

test("hashing exact arguments misses reworded re-plans", async () => {
  assert.ok((await tally("exact_args_ledger", "key", "agent_replan")).dup > 0);
});

test("on a lookup-only provider, every duplicate comes from a provider that broke its own time limit", async () => {
  for (const f of ["late_commit", "stale_read"] as const) for (let i = 0; i < 200; i++) {
    const seed = 50_000 + i, r = rng(seed);
    for (let k = 0; k < 4; k++) r(); // amount, order, coin, gap
    const late = r(), lag = r(), delay = 5_000 * 120 ** late, unseen = 1_000 * 600 ** lag;
    const broke = f === "late_commit" ? delay + 100 > BOUND_MS : unseen + 100 > BOUND_MS;
    // Within a second of the limit, either outcome is a matter of simulated network time.
    if (Math.abs((f === "late_commit" ? delay : unseen) - BOUND_MS) < 1_000) continue;
    assert.equal((await trial("intent_ledger", "lookup", f, seed)).excess > 0, broke, `${f} ${seed}`);
  }
});

test("the README shows the tables that the data gives", () => {
  const readme = readFileSync("README.md", "utf8").replaceAll("\r\n", "\n"), detail = readFileSync("docs/benchmark.md", "utf8").replaceAll("\r\n", "\n");
  assert.ok(readme.includes(summary()), "results table");
  assert.ok(readme.includes(census()), "census table");
  for (const k of KINDS) assert.ok(detail.includes(byFault(k)), k);
  assert.ok(detail.includes(cost()), "cost table");
  assert.ok(readme.includes(agreement()), "agreement table");
  assert.ok(readme.includes(llmTable(loadRuns("test2"))), "model table");
  for (const s of ["test", "test2"] as const) assert.ok(detail.includes(llmTable(loadRuns(s))) && detail.includes(llmByScenario(loadRuns(s))), s);
});

test("Wilson intervals match known values", () => {
  const [lo, hi] = wilson(0, 400);
  assert.equal(lo, 0);
  assert.ok(Math.abs(hi - 0.00951) < 1e-4);
  const [a, b] = wilson(9, 10);
  assert.ok(Math.abs(a - 0.5958) < 1e-3 && Math.abs(b - 0.9821) < 1e-3);
});
