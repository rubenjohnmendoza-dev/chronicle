import assert from "node:assert/strict";
import { test } from "node:test";
import { wilson } from "../bench/run.ts";
import { FAULTS, KINDS, trial, type Fault, type Strategy } from "../bench/sim.ts";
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

test("Wilson intervals match known values", () => {
  const [lo, hi] = wilson(0, 400);
  assert.equal(lo, 0);
  assert.ok(Math.abs(hi - 0.00951) < 1e-4);
  const [a, b] = wilson(9, 10);
  assert.ok(Math.abs(a - 0.5958) < 1e-3 && Math.abs(b - 0.9821) < 1e-3);
});
