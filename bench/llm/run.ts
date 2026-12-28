/** node bench/llm/run.ts dev|test   Needs DEEPSEEK_API_KEY. Writes results/llm-<set>.jsonl, and refuses to overwrite the test set. */
import { existsSync, writeFileSync } from "node:fs";
import { runScenario, type Arm, type Run } from "./agent.ts";
import { deepseek } from "./model.ts";
import { dev, test } from "./scenarios.ts";
import { llmTable } from "./table.ts";

const set = process.argv[2] === "test" ? "test" : "dev", out = `bench/results/llm-${set}.jsonl`;
if (set === "test" && existsSync(out)) throw new Error("The test set has been run. A changed prompt needs new scenarios.");
const trials = set === "test" ? 3 : 1, spent = { usd: 0 }, chat = deepseek(0.2, spent);
const jobs = (set === "test" ? test : dev).flatMap((s) => (["direct", "chronicle"] as Arm[]).flatMap((arm) => Array.from({ length: trials }, (_, t) => ({ s, arm, t: t + 1 }))));
const runs: Run[] = [], queue = [...jobs];
await Promise.all(Array.from({ length: 6 }, async () => { for (let j = queue.shift(); j; j = queue.shift()) runs.push(await runScenario(j.s, j.arm, j.t, chat)); }));
runs.sort((a, b) => a.scenario.localeCompare(b.scenario) || b.arm.localeCompare(a.arm) || a.trial - b.trial);
writeFileSync(out, runs.map((r) => JSON.stringify(r)).join("\n") + "\n");
console.table(runs.map((r) => ({ id: r.scenario, arm: r.arm, t: r.trial, refunds: r.refunds, dup: r.duplicate, missing: r.missing, statuses: r.statuses, final: r.final, falseDone: r.false_done, calls: r.model_calls, tok: r.tokens_in + r.tokens_out, s: +(r.wall_ms / 1000).toFixed(1) })));
console.log(llmTable(runs), `\nEstimated cost: $${spent.usd.toFixed(4)}`);
