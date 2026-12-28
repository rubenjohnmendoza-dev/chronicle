/** Runs every strategy, provider and fault. Splits the work over worker threads. Writes bench/results. */
import { mkdirSync, writeFileSync } from "node:fs";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { FAULTS, KINDS, STRATEGIES, trial, type Fault, type Strategy, type Trial } from "./sim.ts";
import type { Kind } from "./provider.ts";

const TRIALS = Number(process.env["TRIALS"] ?? 1000), SEED = 20261228;

export function wilson(k: number, n: number): [number, number] {
  const z = 1.959964, p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - h) / d), Math.min(1, (c + h) / d)];
}

interface Row {
  provider: Kind; fault: Fault; strategy: Strategy; trials: number; duplicate_trials: number; duplicate_effects: number; short: number;
  unknown: number; recovered: number; silent_wrong: number; mean_extra_turns: number; mean_extra_chars: number; mean_extra_provider_calls: number; median_elapsed_s: number;
}

if (!isMainThread) {
  const rows: Row[] = [];
  for (const [provider, fault] of workerData as [Kind, Fault][]) for (const strategy of STRATEGIES) {
    const ts: Trial[] = [];
    for (let i = 0; i < TRIALS; i++) ts.push(await trial(strategy, provider, fault, SEED + i));
    const count = (f: (t: Trial) => boolean) => ts.filter(f).length, mean = (f: (t: Trial) => number) => +(ts.reduce((s, t) => s + f(t), 0) / TRIALS).toFixed(3);
    rows.push({
      provider, fault, strategy, trials: TRIALS, duplicate_trials: count((t) => t.excess > 0), duplicate_effects: +ts.reduce((s, t) => s + t.excess, 0).toFixed(2), short: count((t) => t.short),
      unknown: count((t) => t.unknown), recovered: count((t) => t.recovered), silent_wrong: count((t) => t.silentWrong), mean_extra_turns: mean((t) => t.extraTurns), mean_extra_chars: mean((t) => t.extraChars),
      mean_extra_provider_calls: mean((t) => t.extraProviderCalls), median_elapsed_s: +(ts.map((t) => t.elapsedMs).sort((a, b) => a - b)[TRIALS >> 1]! / 1000).toFixed(1),
    });
  }
  parentPort!.postMessage(rows);
} else if (import.meta.main) {
  const cells = KINDS.flatMap((k) => FAULTS.map((f) => [k, f] as [Kind, Fault])), lanes = 6;
  const started = Date.now();
  const rows = (await Promise.all(Array.from({ length: lanes }, (_, i) => new Promise<Row[]>((ok, bad) => {
    const w = new Worker(new URL(import.meta.url), { workerData: cells.filter((_, j) => j % lanes === i) });
    w.once("message", ok); w.once("error", bad);
  })))).flat();
  const order = (r: Row) => KINDS.indexOf(r.provider) * 1e4 + FAULTS.indexOf(r.fault) * 100 + STRATEGIES.indexOf(r.strategy);
  rows.sort((a, b) => order(a) - order(b));
  mkdirSync("bench/results", { recursive: true });
  const cols = Object.keys(rows[0]!) as (keyof Row)[];
  writeFileSync("bench/results/raw.csv", [cols.join(","), ...rows.map((r) => cols.map((c) => r[c]).join(","))].join("\n") + "\n");
  console.log(`${rows.length * TRIALS} trials in ${((Date.now() - started) / 1000).toFixed(0)} s`);
  for (const k of KINDS) {
    console.log(`\n${k}: duplicate trials / short / unknown, of ${TRIALS}`);
    console.table(Object.fromEntries(FAULTS.map((f) => [f, Object.fromEntries(STRATEGIES.map((s) => { const r = rows.find((x) => x.provider === k && x.fault === f && x.strategy === s)!; return [s, `${r.duplicate_trials}/${r.short}/${r.unknown}`]; }))])));
  }
}
