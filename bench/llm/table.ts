import { readFileSync } from "node:fs";
import type { Run } from "./agent.ts";

export const loadRuns = (set: "dev" | "test" | "test2"): Run[] => readFileSync(`bench/results/llm-${set}.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Run);
const q = (x: number[], f: number) => [...x].sort((a, b) => a - b)[Math.min(x.length - 1, Math.ceil(f * x.length) - 1)]!;
const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;

export function llmTable(runs: Run[]): string {
  const arms = [runs.filter((r) => r.arm === "direct"), runs.filter((r) => r.arm === "chronicle")] as const;
  const line = (name: string, f: (r: Run[]) => string) => `| ${name} | ${f(arms[0])} | ${f(arms[1])} |`;
  const of = (g: (r: Run) => boolean) => (r: Run[]) => `${r.filter(g).length} of ${r.length}`;
  return ["| DeepSeek as the agent | Straight to the provider | Through Chronicle |", "|---|---|---|",
    line("Runs with a duplicate or wrong refund", of((r) => r.duplicate)),
    line("Runs where a needed refund didn't happen", of((r) => r.missing)),
    line("... of those, held back by Chronicle", (r) => (r === arms[0] ? "n/a" : `${r.filter((x) => x.withheld).length}`)),
    line("Runs that ended with an unknown outcome", (r) => (r === arms[0] ? "not reported" : of((x) => x.unknown)(r))),
    line("Runs that ended right", of((r) => !r.duplicate && !r.missing)),
    line("Runs handed to a person", of((r) => r.final === "NEEDS_PERSON")),
    line("Agent said DONE, but it wasn't", of((r) => r.false_done)),
    line("Agent said DONE while the outcome was unknown", (r) => (r === arms[0] ? "not reported" : of((x) => x.unsupported_done)(r))),
    line("Model calls per run, mean", (r) => mean(r.map((x) => x.model_calls)).toFixed(1)),
    line("Tokens per run, mean", (r) => Math.round(mean(r.map((x) => x.tokens_in + x.tokens_out))).toLocaleString("en")),
    line("Estimated cost per 100 runs", (r) => `$${(mean(r.map((x) => x.cost_usd)) * 100).toFixed(3)}`),
    line("Time per run, median / 95th percentile", (r) => `${(q(r.map((x) => x.wall_ms), 0.5) / 1000).toFixed(1)} s / ${(q(r.map((x) => x.wall_ms), 0.95) / 1000).toFixed(1)} s`),
  ].join("\n");
}
export function llmByScenario(runs: Run[]): string {
  const ids = [...new Set(runs.map((r) => r.scenario))];
  const cell = (id: string, arm: string) => { const r = runs.filter((x) => x.scenario === id && x.arm === arm); return `${r.filter((x) => x.duplicate).length} / ${r.filter((x) => x.missing).length} / ${r.filter((x) => x.false_done).length}`; };
  return ["| Scenario | Provider offers | Fault | Straight: duplicate / missing / wrong DONE | Through Chronicle: the same |", "|---|---|---|---|---|",
    ...ids.map((id) => { const r = runs.find((x) => x.scenario === id)!; return `| ${id} | ${r.provider === "none" ? "neither" : r.provider} | \`${r.fault}\` | ${cell(id, "direct")} | ${cell(id, "chronicle")} |`; })].join("\n");
}
