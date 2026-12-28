import { contractSchema, type Contract } from "../src/contract.ts";
import type { Kind } from "./provider.ts";

export const BOUND_MS = 120_000;

export function contractFor(kind: Kind, over: Record<string, unknown> = {}): Contract {
  const identity = (order: string) => ({ order: { arg: order, normalize: "id_ignore_case" }, amount: { arg: "amount", normalize: "money" } });
  const provider = (order: string) =>
    kind === "key" ? { kind, in: "argument", name: "idempotency_key", retentionMs: 86_400_000 }
    : kind === "lookup" ? { kind, tool: "find_refunds", args: { order_id: "order" }, recordsAt: "refunds", match: { order: { field: "order", normalize: "id_ignore_case" }, amount: { field: "amount", normalize: "integer" } }, idField: "id", createdAtField: "created_at", boundMs: BOUND_MS }
    : { kind };
  const tool = (order: string) => ({ effect: "write", family: "refund", identity: identity(order), windowMs: 86_400_000, provider: provider(order), definiteErrors: ["ORDER_NOT_FOUND", "INVALID"] });
  return contractSchema.parse({
    tenant: "acme", actor: "support-agent", timeoutMs: 30_000, waitBudgetMs: 180_000,
    tools: { issue_refund: tool("order_id"), credit_order: tool("order_ref"), ...(kind === "lookup" ? { find_refunds: { effect: "read" } } : {}) },
    ...over,
  });
}
