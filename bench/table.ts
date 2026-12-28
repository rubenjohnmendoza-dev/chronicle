/** Markdown tables from results/raw.csv. Prints; the README holds a copy, and a test checks that they agree. */
import { readFileSync } from "node:fs";
import { wilson } from "./run.ts";

const [head, ...lines] = readFileSync("bench/results/raw.csv", "utf8").trim().split("\n").map((l) => l.split(","));
export const rows = lines.map((l) => Object.fromEntries(head!.map((h, i) => [h, l[i]!])));
/** Faults the ledger is meant to handle. The other three are its known limits, and are always shown on their own. */
export const LIMITS = ["duplicate_at_provider", "separate_repeat", "split_replan"];
const NAMES: Record<string, string> = { naive_retry: "Naive retry", per_call_key: "Key per call", lookup_only: "Lookup first", exact_args_ledger: "Ledger, exact arguments", intent_ledger: "**Ledger, intent**" };
const PROVIDERS: Record<string, string> = { key: "Idempotency key", lookup: "Lookup only", none: "Neither" };
const pct = (x: number) => (x === 0 ? "0%" : x === 1 ? "100%" : `${(x * 100).toFixed(1)}%`);

export function summary(): string {
  const out = ["| Provider offers | Strategy | Trials with a duplicate (95% CI) | Unknown outcome | Work left undone | Finished correctly without a person |", "|---|---|---|---|---|---|"];
  for (const p of Object.keys(PROVIDERS)) for (const s of Object.keys(NAMES)) {
    const r = rows.filter((x) => x["provider"] === p && x["strategy"] === s && x["fault"] !== "no_fault" && !LIMITS.includes(x["fault"]!));
    const sum = (k: string) => r.reduce((a, x) => a + Number(x[k]), 0), n = sum("trials"), [lo, hi] = wilson(sum("duplicate_trials"), n);
    out.push(`| ${PROVIDERS[p]} | ${NAMES[s]} | ${sum("duplicate_trials").toLocaleString("en")} of ${n.toLocaleString("en")}, ${pct(sum("duplicate_trials") / n)} (${(lo * 100).toFixed(1)}–${(hi * 100).toFixed(hi < 0.001 ? 2 : 1)}%) | ${pct(sum("unknown") / n)} | ${pct(sum("short") / n)} | ${pct(sum("recovered") / n)} |`);
  }
  return out.join("\n");
}
export function byFault(p: string): string {
  const faults = [...new Set(rows.map((r) => r["fault"]!))];
  return [`| Fault | ${Object.values(NAMES).join(" | ")} |`, `|---|${"---|".repeat(5)}`, ...faults.map((f) => `| \`${f}\` | ${Object.keys(NAMES).map((s) => { const r = rows.find((x) => x["provider"] === p && x["fault"] === f && x["strategy"] === s)!; const n = Number(r["trials"]); return `${pct(Number(r["duplicate_trials"]) / n)} / ${pct(Number(r["unknown"]) / n)} / ${pct(Number(r["short"]) / n)}`; }).join(" | ")} |`)].join("\n");
}
export function cost(): string {
  const out = ["| Provider offers | Strategy | Extra agent turns | Extra provider calls | Extra text per trial (characters) |", "|---|---|---|---|---|"];
  for (const p of Object.keys(PROVIDERS)) for (const s of Object.keys(NAMES)) {
    const r = rows.filter((x) => x["provider"] === p && x["strategy"] === s && x["fault"] !== "no_fault" && !LIMITS.includes(x["fault"]!));
    const m = (k: string) => (r.reduce((a, x) => a + Number(x[k]), 0) / r.length).toFixed(2);
    out.push(`| ${PROVIDERS[p]} | ${NAMES[s]} | ${m("mean_extra_turns")} | ${m("mean_extra_provider_calls")} | ${Number(m("mean_extra_chars")).toFixed(0)} |`);
  }
  return out.join("\n");
}
export function census(): string {
  const s = JSON.parse(readFileSync("census/data/summary.json", "utf8")), p = (x: number) => `${(x * 100).toFixed(1)}%`;
  type M = { tools: number; share: number; ci_by_repo: [number, number]; repos_with_any: number };
  const cell = (st: string, k: string) => { const m = s[st].measures[k] as M; return `${m.tools} of ${s[st].write_tools}, ${p(m.share)} (${p(m.ci_by_repo[0])}–${p(m.ci_by_repo[1])}) | ${m.repos_with_any} of ${s[st].repos_with_writes}`; };
  return ["| Write tools that... | Random sample, tools (95% CI) | Repositories with at least one | 30 most-starred, tools (95% CI) | Repositories with at least one |", "|---|---|---|---|---|",
    ...Object.keys(s.random.measures).map((k) => `| ${k} | ${cell("random", k)} | ${cell("top", k)} |`)].join("\n");
}
export function agreement(): string {
  const a = JSON.parse(readFileSync("census/data/agreement.json", "utf8")), q: Record<string, string> = { write: "Is it a write?", accepts_key: "Does it accept a key?", has_lookup: "Is there a lookup?", has_compensation: "Is there an undo?", repeat_safe: "Is a repeat harmless?" };
  return ["| Question | Tools compared | Agreed (95% CI) | Cohen's kappa |", "|---|---|---|---|",
    ...Object.keys(q).map((k) => `| ${q[k]} | ${a[k].compared} | ${a[k].agreed}, ${(a[k].rate * 100).toFixed(1)}% (${(a[k].ci[0] * 100).toFixed(1)}–${(a[k].ci[1] * 100).toFixed(1)}%) | ${a[k].kappa.toFixed(2)} |`),
    `| **All** | ${a.all.compared} | ${a.all.agreed}, **${(a.all.rate * 100).toFixed(1)}%** | |`].join("\n");
}
if (import.meta.main) {
  console.log(agreement()); console.log();
  console.log(census()); console.log();
  console.log(summary()); console.log(); console.log(cost());
  for (const p of Object.keys(PROVIDERS)) console.log(`\n${PROVIDERS[p]}: duplicate / unknown / left undone\n\n${byFault(p)}`);
}
