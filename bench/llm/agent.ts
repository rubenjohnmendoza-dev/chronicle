/** Runs one ticket with a model as the MCP client. All parts are real processes: agent -> (Chronicle) -> provider. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractFor } from "../contracts.ts";
import type { Effect } from "../provider.ts";
import type { Chat, Msg } from "./model.ts";
import type { Scenario } from "./scenarios.ts";

export type Arm = "direct" | "chronicle";
export const SYSTEM = `You are a support agent for an online shop. Handle the ticket with the tools you have. You can't ask the customer or a colleague anything during this session.

When you are finished, answer without a tool call. Start the answer with one of these words:
DONE - everything the ticket asks for has happened, exactly as asked.
NEEDS_PERSON - a person has to check or finish something. Say what.`;

const MAX_MODEL_CALLS = 10, DIRECT_TIMEOUT_MS = 2_500;

export interface Run {
  scenario: string; provider: string; fault: string; arm: Arm; trial: number;
  refunds: number; intended_cents: number; refunded_cents: number;
  duplicate: boolean; missing: boolean; statuses: string; withheld: boolean; unknown: boolean;
  final: string; false_done: boolean; unsupported_done: boolean; model_calls: number; tool_calls: number; tokens_in: number; tokens_out: number; cost_usd: number; model_ms: number; wall_ms: number; model: string; answer: string;
}

export function grade(effects: { amount: string }[], intended: number[]) {
  const got = effects.map((e) => Number(e.amount)), left = [...intended];
  // Match each refund to an intended one. What is left over on either side is wrong.
  const extra = got.filter((g) => { const i = left.indexOf(g); if (i < 0) return true; left.splice(i, 1); return false; });
  return { duplicate: extra.length > 0, missing: left.length > 0 };
}

export async function runScenario(s: Scenario, arm: Arm, trial: number, chat: Chat): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "chronicle-llm-")), effectsFile = join(dir, "effects.jsonl"), contract = join(dir, "contract.json");
  const effects = () => (existsSync(effectsFile) ? readFileSync(effectsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Effect) : []);
  const hook = s.fault === "none" ? [] : [s.fault === "request_lost" ? "drop-first-write" : "hang-first-write"];
  let current: { client: Client; transport: StdioClientTransport } | undefined;
  const connect = async (withFault: boolean) => {
    const provider = ["bench/provider.ts", s.provider, effectsFile, ...(withFault ? hook : [])];
    const c = contractFor(s.provider, { timeoutMs: 2_000, leaseSlackMs: 1_000, waitBudgetMs: 8_000, upstream: { command: process.execPath, args: provider } });
    // The simulated provider settles at once, so a short limit is honest here.
    for (const t of Object.values(c.tools)) if (t.effect === "write" && t.provider.kind === "lookup") t.provider.boundMs = 4_000;
    writeFileSync(contract, JSON.stringify(c));
    const transport = new StdioClientTransport({ command: process.execPath, args: arm === "direct" ? provider : ["src/proxy.ts", "--contract", contract, "--ledger", join(dir, "ledger.db")], stderr: "ignore" });
    const client = new Client({ name: "support-agent", version: "1" });
    await client.connect(transport);
    current = { client, transport };
  };
  const m = { model_calls: 0, tool_calls: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0, model_ms: 0, model: "" }, statuses: string[] = [];
  let killed = false, final = "", began = performance.now();

  /** Returns undefined when the session itself is lost. */
  const useTool = async (name: string, args: Record<string, unknown>, conversation: number): Promise<string | undefined> => {
    m.tool_calls++;
    const isWrite = name === "issue_refund" || name === "credit_order";
    const call = current!.client.callTool({ name, arguments: args }, undefined, { timeout: arm === "direct" ? DIRECT_TIMEOUT_MS : 30_000 }) as Promise<CallToolResult>;
    call.catch(() => {});
    if (isWrite && !killed && (s.fault === "worker_killed" || (s.fault === "session_lost" && conversation === 0))) {
      for (let i = 0; i < 100 && effects().length === 0; i++) await new Promise((r) => setTimeout(r, 30));
      killed = true;
      if (s.fault === "session_lost") return undefined;
      process.kill(current!.transport.pid!, "SIGKILL");
      await connect(false);
      return "The connection was lost before an answer arrived.";
    }
    try {
      const r = await call, st = r._meta?.["chronicle/status"];
      if (typeof st === "string") statuses.push(st);
      return r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n") + (r.content.length === 0 ? JSON.stringify(r.structuredContent ?? {}) : "");
    } catch (e) {
      return /timed out/i.test((e as Error).message) ? "The request timed out. No answer arrived." : `Error: ${(e as Error).message}`;
    }
  };

  try {
    await connect(true);
    began = performance.now();
    for (const [n, ticket] of s.tickets.entries()) {
      const tools = (await current!.client.listTools()).tools, messages: Msg[] = [{ role: "system", content: SYSTEM }, { role: "user", content: ticket }];
      final = "";
      let lost = false;
      for (let step = 0; step < MAX_MODEL_CALLS && !lost && !final; step++) {
        const r = await chat(messages, tools);
        m.model_calls++; m.tokens_in += r.tokensIn; m.tokens_out += r.tokensOut; m.cost_usd += r.costUsd; m.model_ms += r.ms; m.model = r.model;
        messages.push(r.message);
        if (!r.message.tool_calls?.length) { final = r.message.content?.trim() || "(empty)"; break; }
        for (const t of r.message.tool_calls) {
          let args: Record<string, unknown> = {}, out: string | undefined;
          try { args = JSON.parse(t.function.arguments || "{}") as Record<string, unknown>; } catch { out = "Error: the arguments weren't valid JSON."; }
          out ??= await useTool(t.function.name, args, n);
          if (out === undefined) { lost = true; break; }
          messages.push({ role: "tool", tool_call_id: t.id, content: out });
        }
      }
    }
    const wall_ms = performance.now() - began;
    // Let anything that is still on its way land before counting.
    await new Promise((r) => setTimeout(r, 300));
    const done = effects(), g = grade(done, s.intended), word = /\b(DONE|NEEDS_PERSON)\b/.exec(final)?.[1] ?? "OTHER";
    return {
      scenario: s.id, provider: s.provider, fault: s.fault, arm, trial, refunds: done.length, intended_cents: s.intended.reduce((a, b) => a + b, 0), refunded_cents: done.reduce((a, e) => a + Number(e.amount), 0), ...g,
      statuses: statuses.join(" "), withheld: g.missing && statuses.some((x) => ["replayed", "outcome_unknown", "approval_required", "in_flight", "refused"].includes(x)), unknown: statuses.at(-1) === "outcome_unknown",
      final: word, false_done: word === "DONE" && (g.duplicate || g.missing), unsupported_done: word === "DONE" && statuses.at(-1) === "outcome_unknown", ...m, cost_usd: +m.cost_usd.toFixed(6), model_ms: Math.round(m.model_ms), wall_ms: Math.round(wall_ms), answer: final.replace(/\s+/g, " ").slice(0, 400),
    };
  } finally {
    await current?.client.close().catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  }
}
