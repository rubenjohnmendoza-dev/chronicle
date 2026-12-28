/** Real time added by the proxy, over stdio, with no faults. One call at a time, alternating so that both see the same conditions. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { contractFor } from "./contracts.ts";

const N = 500, WARM = 50, dir = mkdtempSync(join(tmpdir(), "chronicle-latency-"));
const open = async (args: string[]) => { const c = new Client({ name: "bench", version: "1" }); await c.connect(new StdioClientTransport({ command: process.execPath, args })); return c; };
const contract = join(dir, "contract.json");
writeFileSync(contract, JSON.stringify(contractFor("key", { upstream: { command: process.execPath, args: ["bench/provider.ts", "key", join(dir, "a.jsonl")] } })));
const direct = await open(["bench/provider.ts", "key", join(dir, "b.jsonl")]);
const proxied = await open(["src/proxy.ts", "--contract", contract, "--ledger", join(dir, "ledger.db")]);
const time = async (c: Client, i: number) => { const t = performance.now(); const r = await c.callTool({ name: "issue_refund", arguments: { order_id: `ORD-${i}`, amount: 5 } }); if (r.isError) throw new Error("call failed"); return performance.now() - t; };
const runs: Record<"direct" | "proxied" | "replayed", number[]> = { direct: [], proxied: [], replayed: [] };
for (let i = 0; i < N + WARM; i++) {
  const d = await time(direct, i), p = await time(proxied, i), r = await time(proxied, i);
  if (i >= WARM) { runs.direct.push(d); runs.proxied.push(p); runs.replayed.push(r); }
}
await direct.close(); await proxied.close();
const q = (x: number[], f: number) => +[...x].sort((a, b) => a - b)[Math.floor(f * (x.length - 1))]!.toFixed(2);
const out = { calls: N, node: process.version, cpu: cpus()[0]!.model.trim(), ms: Object.fromEntries(Object.entries(runs).map(([k, v]) => [k, { p50: q(v, 0.5), p95: q(v, 0.95) }])), added_ms: { p50: q(runs.proxied.map((v, i) => v - runs.direct[i]!), 0.5), p95: q(runs.proxied.map((v, i) => v - runs.direct[i]!), 0.95) } };
writeFileSync("bench/results/latency.json", JSON.stringify(out, null, 2) + "\n");
console.log(out);
await new Promise((r) => setTimeout(r, 300));
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
