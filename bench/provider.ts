/** Invented payment provider. Three versions of the same API, which differ only in what they offer for recovery. */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { normalize } from "../src/canonical.ts";
import type { Args } from "../src/contract.ts";

export type Kind = "key" | "lookup" | "none";
export interface Effect { id: string; order: string; amount: string; at: number; visibleAt: number; key?: string }

const ok = (data: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
const fail = (code: string): CallToolResult => ({ content: [{ type: "text", text: code }], structuredContent: { code }, isError: true });

export class Provider {
  readonly kind: Kind;
  readonly effects: Effect[] = [];
  readonly now: () => number;
  /** How long a new record stays missing from lookups. */
  lagMs = 0;
  onEffect: (e: Effect) => void = () => {};
  calls = 0;

  constructor(kind: Kind, now: () => number = Date.now) { this.kind = kind; this.now = now; }

  handle(tool: string, args: Args): CallToolResult {
    this.calls++;
    if (tool === "find_refunds") {
      if (this.kind !== "lookup") return fail("NO_SUCH_TOOL");
      const order = normalize("id_ignore_case", args["order_id"]);
      return ok({ refunds: this.effects.filter((e) => e.order === order && e.visibleAt <= this.now()).map(({ id, order, amount, at }) => ({ id, order, amount, created_at: at })) });
    }
    if (tool !== "issue_refund" && tool !== "credit_order") return fail("NO_SUCH_TOOL");
    const orderArg = args[tool === "issue_refund" ? "order_id" : "order_ref"];
    let order: string, amount: string;
    try { order = normalize("id_ignore_case", orderArg); amount = normalize("money", args["amount"]); } catch { return fail("INVALID"); }
    if (order.startsWith("MISSING")) return fail("ORDER_NOT_FOUND");
    const key = this.kind === "key" && typeof args["idempotency_key"] === "string" ? args["idempotency_key"] : undefined;
    const seen = key && this.effects.find((e) => e.key === key);
    if (seen) return seen.order === order && seen.amount === amount ? ok({ id: seen.id, order, amount }) : fail("KEY_REUSED");
    const e: Effect = { id: `rf_${this.effects.length + 1}`, order, amount, at: this.now(), visibleAt: this.now() + this.lagMs, ...(key ? { key } : {}) };
    this.effects.push(e);
    this.onEffect(e);
    return ok({ id: e.id, order, amount });
  }

  tools() {
    const props = { amount: { type: ["number", "string"] }, note: { type: "string" }, ...(this.kind === "key" ? { idempotency_key: { type: "string", description: "Optional. A repeat with the same key is not applied twice." } } : {}) };
    return [
      { name: "issue_refund", description: "Refund an order.", inputSchema: { type: "object" as const, properties: { order_id: { type: "string" }, ...props }, required: ["order_id", "amount"] } },
      { name: "credit_order", description: "Credit an order.", inputSchema: { type: "object" as const, properties: { order_ref: { type: "string" }, ...props }, required: ["order_ref", "amount"] } },
      ...(this.kind === "lookup" ? [{ name: "find_refunds", description: "List refunds for an order.", inputSchema: { type: "object" as const, properties: { order_id: { type: "string" } }, required: ["order_id"] }, annotations: { readOnlyHint: true } }] : []),
    ];
  }
}

/** Run as a real MCP server. Effects go to a file, so they outlive the process like a real provider's records. */
if (import.meta.main) {
  const [kind, file, hangOn] = process.argv.slice(2) as [Kind, string, string | undefined];
  const p = new Provider(kind);
  if (existsSync(file)) for (const l of readFileSync(file, "utf8").split("\n").filter(Boolean)) p.effects.push(JSON.parse(l) as Effect);
  p.onEffect = (e) => appendFileSync(file, JSON.stringify(e) + "\n");
  let writes = 0;
  const s = new Server({ name: `refunds-${kind}`, version: "1.0.0" }, { capabilities: { tools: {} } });
  s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: p.tools() as never }));
  s.setRequestHandler(CallToolRequestSchema, async (r) => {
    // Test hooks for the first write of this run: never answer, either after acting on it or without acting on it.
    const first = r.params.name !== "find_refunds" && ++writes === 1;
    if (first && hangOn === "drop-first-write") await new Promise(() => {});
    const out = p.handle(r.params.name, (r.params.arguments ?? {}) as Args);
    if (first && hangOn === "hang-first-write") await new Promise(() => {});
    return out;
  });
  await s.connect(new StdioServerTransport());
}
