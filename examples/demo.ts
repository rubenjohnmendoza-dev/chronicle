/** One minute, real processes: the provider commits a refund, its answer is lost, and the agent plans the refund again in other words. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractFor } from "../bench/contracts.ts";
import type { Kind } from "../bench/provider.ts";

const dir = mkdtempSync(join(tmpdir(), "chronicle-demo-"));
const first = { order_id: "ORD-1001", amount: 120.5, note: "Parcel arrived damaged" };
const again = { order_id: "ord-1001", amount: "120.50", note: "Customer says the item was broken" };
const count = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).length : 0);
const connect = async (args: string[]) => { const c = new Client({ name: "demo", version: "1" }); await c.connect(new StdioClientTransport({ command: process.execPath, args })); return c; };
const call = (c: Client, args: Record<string, unknown>, timeout: number) => c.callTool({ name: "issue_refund", arguments: args }, undefined, { timeout }).catch(() => undefined);

console.log("1. Without Chronicle");
const f0 = join(dir, "plain.jsonl"), plain = await connect(["bench/provider.ts", "none", f0, "hang-first-write"]);
await call(plain, first, 1_500);
console.log(`   The answer was lost. Refunds at the provider: ${count(f0)}`);
await call(plain, again, 5_000);
console.log(`   The agent planned it again.  Refunds at the provider: ${count(f0)}\n`);
await plain.close();

for (const [n, kind, label] of [[2, "key", "a provider that accepts a key"], [3, "none", "a provider with no key and no lookup"]] as [number, Kind, string][]) {
  const f = join(dir, `${kind}.jsonl`), contract = join(dir, `${kind}.json`);
  writeFileSync(contract, JSON.stringify(contractFor(kind, { timeoutMs: 1_000, leaseSlackMs: 500, upstream: { command: process.execPath, args: ["bench/provider.ts", kind, f, "hang-first-write"] } })));
  const c = await connect(["src/proxy.ts", "--contract", contract, "--ledger", join(dir, `${kind}.db`)]);
  console.log(`${n}. With Chronicle, and ${label}`);
  for (const [who, args] of [["First request", first], ["Planned again", again]] as const) {
    const r = await call(c, args, 20_000);
    console.log(`   ${who}: ${r?._meta?.["chronicle/status"]}. Refunds at the provider: ${count(f)}`);
    if (args === again) console.log(`   The agent is told: ${(r?.content as { text: string }[]).at(-1)!.text}\n`);
  }
  await c.close();
}
await new Promise((r) => setTimeout(r, 300));
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
