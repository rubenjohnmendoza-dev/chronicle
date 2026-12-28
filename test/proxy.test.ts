import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { contractFor } from "../bench/contracts.ts";
import type { Kind } from "../bench/provider.ts";
import type { WriteTool } from "../src/contract.ts";
import { run } from "../src/ops.ts";
import { refund } from "./helpers.ts";

const dirs: string[] = [];
after(async () => { await wait(300); for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

/** Real processes: a client, the proxy and a provider, all over stdio. */
function site(kind: Kind, o: { hang?: boolean; always?: boolean; timeoutMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "chronicle-")); dirs.push(dir);
  const effects = join(dir, "effects.jsonl"), ledger = join(dir, "ledger.db"), file = join(dir, "contract.json");
  const write = (hang: boolean) => {
    const c = contractFor(kind, { timeoutMs: o.timeoutMs ?? 5_000, leaseSlackMs: 1_000, upstream: { command: process.execPath, args: ["bench/provider.ts", kind, effects, ...(hang ? ["hang-first-write"] : [])] } });
    if (o.always) (c.tools["issue_refund"] as WriteTool).approval = "always";
    writeFileSync(file, JSON.stringify(c));
  };
  write(o.hang ?? false);
  return {
    ledger, noHang: () => write(false),
    count: () => (existsSync(effects) ? readFileSync(effects, "utf8").split("\n").filter(Boolean).length : 0),
    async connect(elicit?: () => { action: "accept" | "decline"; content?: { approve: boolean } }) {
      const client = new Client({ name: "agent", version: "1" }, { capabilities: elicit ? { elicitation: {} } : {} });
      if (elicit) client.setRequestHandler(ElicitRequestSchema, async () => elicit());
      const transport = new StdioClientTransport({ command: process.execPath, args: ["src/proxy.ts", "--contract", file, "--ledger", ledger], stderr: "ignore" });
      await client.connect(transport);
      return { client, transport, refund: (args: Record<string, unknown> = refund) => client.callTool({ name: "issue_refund", arguments: args }) };
    },
  };
}
const status = (r: { _meta?: Record<string, unknown> | undefined }) => r._meta?.["chronicle/status"];

describe("over stdio", { concurrency: true }, () => {
test("listed tools only, one effect for a reworded repeat", async () => {
  const s = site("key"), a = await s.connect();
  const names = (await a.client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["chronicle_request_repeat", "chronicle_status", "credit_order", "issue_refund"]);
  const first = await a.refund();
  assert.equal(status(first), "executed");
  assert.equal(status(await a.refund({ ...refund, note: "new words", amount: "120.50" })), "replayed");
  const st = await a.client.callTool({ name: "chronicle_status", arguments: { operation_id: first._meta!["chronicle/operation"] } });
  assert.match(JSON.stringify(st.content), /committed/);
  assert.equal(s.count(), 1);
  await a.client.close();
});

test("the proxy is killed after the provider commits, and a new one doesn't repeat it", async () => {
  const s = site("key", { hang: true, timeoutMs: 1_000 }), a = await s.connect();
  a.refund().catch(() => {});
  for (let i = 0; i < 100 && s.count() === 0; i++) await wait(50);
  assert.equal(s.count(), 1);
  process.kill(a.transport.pid!, "SIGKILL");
  s.noHang();
  const b = await s.connect();
  // The dead worker's lease lasts 2 s. Until then, the answer is "already running".
  let r = await b.refund({ ...refund, note: "planned again" });
  assert.equal(status(r), "in_flight");
  for (let i = 0; i < 40 && status(r) === "in_flight"; i++) { await wait(250); r = await b.refund({ ...refund, note: "planned again" }); }
  assert.equal(status(r), "executed");
  assert.equal(s.count(), 1);
  await b.client.close();
});

test("elicitation yes and no", async () => {
  for (const [approve, want, effects] of [[true, "executed", 1], [false, "refused", 0]] as const) {
    const s = site("none", { always: true }), a = await s.connect(() => ({ action: "accept", content: { approve } }));
    assert.equal(status(await a.refund()), want);
    assert.equal(s.count(), effects);
    await a.client.close();
  }
});

test("with no elicitation, the operator command approves", async () => {
  const s = site("none", { always: true }), a = await s.connect(), out: string[] = [];
  const ops = (...x: string[]) => { out.length = 0; return run([...x, "--ledger", s.ledger, "--tenant", "acme"], (l) => out.push(l)); };
  assert.equal(status(await a.refund()), "approval_required");
  assert.equal(ops("approvals"), 0);
  const nonce = out[0]!.split(" ")[0]!;
  assert.equal(ops("approve", nonce), 2, "a name is required");
  assert.equal(ops("approve", nonce, "--by", "Ana"), 0);
  assert.equal(ops("approve", nonce, "--by", "Ana"), 1);
  assert.equal(status(await a.refund()), "executed");
  assert.equal(s.count(), 1);
  await a.client.close();
});

test("the operator command settles an unknown outcome", async () => {
  const s = site("none", { hang: true, timeoutMs: 1_000 }), a = await s.connect(), out: string[] = [];
  const ops = (...x: string[]) => { out.length = 0; return run([...x, "--ledger", s.ledger, "--tenant", "acme"], (l) => out.push(l)); };
  assert.equal(status(await a.refund()), "outcome_unknown");
  assert.equal(ops("unknown"), 0);
  const id = out[0]!.split(" ")[0]!;
  assert.equal(ops("resolve", id, "committed", "--by", "Ana"), 2, "evidence is required");
  assert.equal(ops("resolve", id, "committed", "--by", "Ana", "--evidence", "seen in the refunds page"), 0);
  assert.equal(ops("show", id), 0);
  assert.match(out.join("\n"), /resolved_by_person/);
  assert.equal(status(await a.refund()), "replayed");
  assert.equal(s.count(), 1);
  await a.client.close();
});
});
