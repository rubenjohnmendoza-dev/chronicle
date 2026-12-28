import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { canonical, normalize } from "./canonical.ts";
import { deriveIntent, IntentError, type Args, type Contract, type Intent, type WriteTool } from "./contract.ts";
import type { Approval, Begin, Call, Ledger, Operation } from "./ledger.ts";

export type Status =
  | "executed" | "replayed" | "in_flight" | "outcome_unknown" | "not_executed" | "approval_required" | "refused";

export interface Reply { status: Status; result: CallToolResult; opId?: string }

export interface Upstream {
  call(tool: string, args: Args, meta: Record<string, unknown>): Promise<CallToolResult>;
}

export interface Clock { now(): number; sleep(ms: number): { done: Promise<void>; cancel(): void } }

export const realClock: Clock = {
  now: Date.now,
  sleep(ms) {
    let t: NodeJS.Timeout;
    return { done: new Promise((r) => { t = setTimeout(r, ms); }), cancel: () => clearTimeout(t) };
  },
};

/** The request provably never ran, for example because the server rejected the parameters. */
export class NotSent extends Error {}

export type Approver = (a: Approval) => Promise<"granted" | "denied" | "unavailable">;

const APPROVAL_TTL_MS = 15 * 60_000;
const MAX_ATTEMPTS = 4;
const POLL_MS = [1_000, 2_000, 5_000, 10_000];

const say = (status: Status, text: string, opId?: string, base?: CallToolResult): Reply => ({
  status, opId,
  result: {
    ...(base ?? {}),
    content: [...(base?.content ?? []), { type: "text", text }],
    isError: status !== "executed" && status !== "replayed",
    _meta: { ...(base?._meta ?? {}), "chronicle/status": status, ...(opId ? { "chronicle/operation": opId } : {}) },
  },
});

const at = (value: unknown, path: string): unknown => path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], value);

function errorCode(r: CallToolResult): string | undefined {
  const code = at(r.structuredContent, "code");
  return typeof code === "string" ? code : undefined;
}

export class Engine {
  readonly contract: Contract;
  readonly ledger: Ledger;
  readonly upstream: Upstream;
  readonly clock: Clock;
  readonly approver: Approver | undefined;
  readonly derive: typeof deriveIntent;

  constructor(o: { contract: Contract; ledger: Ledger; upstream: Upstream; clock?: Clock; approver?: Approver; derive?: typeof deriveIntent }) {
    this.contract = o.contract;
    this.ledger = o.ledger;
    this.upstream = o.upstream;
    this.clock = o.clock ?? realClock;
    this.approver = o.approver;
    this.derive = o.derive ?? deriveIntent;
  }

  private get leaseMs(): number { return this.contract.timeoutMs + this.contract.leaseSlackMs; }

  /** Cancelling stops new sends, not the bookkeeping: a request already sent is still watched and recorded. */
  async call(tool: string, args: Args, callId: string, cancelled?: AbortSignal): Promise<Reply> {
    const rule = this.contract.tools[tool];
    if (!rule) return say("refused", `"${tool}" isn't in the contract, so it's blocked. Ask the owner to add it.`);
    if (rule.effect === "read") return { status: "executed", result: await this.upstream.call(tool, args, {}) };

    let intent: Intent;
    try {
      intent = this.derive(this.contract, rule, args);
    } catch (e) {
      if (e instanceof IntentError) return say("refused", `Not sent: ${e.message}.`);
      throw e;
    }
    const call: Call = { tenant: this.contract.tenant, actor: this.contract.actor, tool, args, callId };
    const start = () => this.ledger.begin(call, intent, { windowMs: rule.windowMs, leaseMs: this.leaseMs, approvalAlways: rule.approval === "always" });

    let b = await this.settled(start(), start, cancelled);
    if (b.kind === "approval_required") {
      const a = await this.askPerson(call, "This tool always needs approval.");
      if (a !== "granted") return this.approvalReply(a);
      b = await this.settled(start(), start, cancelled);
      if (b.kind === "approval_required") return this.approvalReply("unavailable");
    }
    switch (b.kind) {
      case "replay": return this.replay(b.op, tool, args);
      case "in_flight": return say("in_flight", `The same request is already running as ${b.op.op_id}. Don't send it again. Check it with chronicle_status.`, b.op.op_id);
      case "execute": return this.dispatch(b.op, b.lease, rule, cancelled);
      case "recover": {
        const r = await this.recover(b.op, b.lease, this.ruleFor(b.op), cancelled);
        const diff = this.differences(b.op, tool, args);
        if (r.status === "executed" && diff) r.result.content = [...r.result.content, { type: "text", text: diff.trim() }];
        return r;
      }
    }
  }

  /** While the first request is still running, wait for it instead of handing the wait to the agent, which tends to give up.
   *  Stops at the wait budget. When the first worker is dead, its lease runs out and this call recovers the operation. */
  private async settled(b: Begin, again: () => Begin, cancelled?: AbortSignal): Promise<Begin> {
    const until = this.clock.now() + this.contract.waitBudgetMs;
    while (b.kind === "in_flight" && !cancelled?.aborted && this.clock.now() < until) {
      const op = this.ledger.get(b.op.op_id)!, now = this.clock.now();
      if (op.state === "in_flight" && op.lease_until > now) await this.clock.sleep(Math.max(1, Math.min(500, op.lease_until - now, until - now))).done;
      else b = again();
    }
    return b;
  }

  /** Ask for a deliberate second effect. The approval covers one later call with exactly these arguments. */
  async requestRepeat(tool: string, args: Args, reason: string, callId: string): Promise<Reply> {
    const rule = this.contract.tools[tool];
    if (rule?.effect !== "write") return say("refused", `"${tool}" isn't a write tool in the contract.`);
    const call: Call = { tenant: this.contract.tenant, actor: this.contract.actor, tool, args, callId };
    const a = await this.askPerson(call, `Repeat of an effect that already happened. The agent says: ${reason}`);
    if (a === "granted") return say("executed", "A person approved one repeat. Send the same call again with exactly the same arguments.");
    return this.approvalReply(a);
  }

  private async askPerson(call: Call, reason: string): Promise<"granted" | "denied" | Approval | "unavailable"> {
    const a = this.ledger.requestApproval(call, reason, APPROVAL_TTL_MS);
    if (a.status === "granted") return "granted";
    const answer = this.approver ? await this.approver(a) : "unavailable";
    if (answer === "unavailable") return a;
    const by = `elicitation:${call.actor}`;
    return this.ledger.decide(call.tenant, a.nonce, answer, by) ? answer : "unavailable";
  }

  private approvalReply(a: "denied" | "unavailable" | Approval | string): Reply {
    if (a === "denied") return say("refused", "A person said no. Nothing was sent.");
    const id = typeof a === "object" ? ` Request ${(a as Approval).nonce}.` : "";
    return say("approval_required", `Nothing was sent. A person must approve this first.${id} Then send the same call again.`);
  }

  private ruleFor(op: Operation): WriteTool {
    const rule = this.contract.tools[op.tool];
    if (rule?.effect !== "write") throw new Error(`${op.op_id} used "${op.tool}", which is no longer a write tool in the contract`);
    return rule;
  }

  /** Say what was ignored, so a reworded request can't look as if its new wording was applied. */
  private differences(op: Operation, tool: string, args: Args): string {
    if (op.tool !== tool) return ` The first request used "${op.tool}".`;
    const before = JSON.parse(op.args_json) as Args;
    const changed = [...new Set([...Object.keys(before), ...Object.keys(args)])].filter((k) => canonical(before[k]) !== canonical(args[k]));
    return changed.length ? ` Your request was worded differently in: ${changed.join(", ")}. Those changes were not applied.` : "";
  }

  private replay(op: Operation, tool: string, args: Args): Reply {
    return say("replayed", `Already done as ${op.op_id}, so it was not sent again.${this.differences(op, tool, args)} If a second effect is really intended, use chronicle_request_repeat.`, op.op_id, JSON.parse(op.outcome_json!) as CallToolResult);
  }

  private async dispatch(op: Operation, lease: string, rule: WriteTool, cancelled?: AbortSignal): Promise<Reply> {
    if (cancelled?.aborted && op.last_dispatch_at === null) {
      this.ledger.settle(op.op_id, lease, "not_executed", undefined, "cancelled before it was sent");
      return say("not_executed", "Cancelled before anything was sent.", op.op_id);
    }
    if (cancelled?.aborted) return this.escalate(op, lease, "the caller cancelled, so nothing more was sent");
    if (!this.ledger.dispatched(op.op_id, lease, this.leaseMs)) return this.lost(op);
    // Always the recorded arguments: a reworded retry under the same key would be rejected, or worse, applied.
    const args = JSON.parse(op.args_json) as Args;
    const meta: Record<string, unknown> = {};
    if (rule.provider.kind === "key") (rule.provider.in === "argument" ? args : meta)[rule.provider.name] = op.op_id;

    const timer = this.clock.sleep(this.contract.timeoutMs);
    let timedOut = false;
    const refOf = (r: CallToolResult): string | null => {
      const ref = rule.provider.kind === "lookup" ? at(r.structuredContent, rule.provider.idField) : undefined;
      return ref === undefined ? null : String(ref);
    };
    const sent = this.upstream.call(op.tool, args, meta).then(
      (r) => { if (timedOut && !r.isError) this.ledger.settleLate(op.op_id, r, refOf(r)); return { r }; },
      (e: unknown) => ({ e }),
    );
    const got = await Promise.race([sent, timer.done.then(() => { timedOut = true; return { e: new Error("timed out") }; })]);
    timer.cancel();

    if ("r" in got && !got.r.isError) {
      if (!this.ledger.settle(op.op_id, lease, "committed", got.r, "provider confirmed", refOf(got.r))) return this.lost(op);
      return { status: "executed", opId: op.op_id, result: { ...got.r, _meta: { ...got.r._meta, "chronicle/status": "executed", "chronicle/operation": op.op_id } } };
    }
    const firstTry = this.ledger.get(op.op_id)!.attempts === 1;
    const definite = "r" in got ? rule.definiteErrors.includes(errorCode(got.r) ?? "") : got.e instanceof NotSent;
    // A refusal of a retry says nothing about an earlier attempt that may have worked.
    if (definite && firstTry) {
      this.ledger.settle(op.op_id, lease, "not_executed", undefined, "provider refused");
      return "r" in got ? { status: "not_executed", opId: op.op_id, result: got.r } : say("not_executed", `Refused: ${(got.e as Error).message}`, op.op_id);
    }
    return this.recover(this.ledger.get(op.op_id)!, lease, rule, cancelled);
  }

  /** The request may have been sent and the outcome isn't known. What happens next depends on the provider. */
  private async recover(op: Operation, lease: string, rule: WriteTool, cancelled?: AbortSignal): Promise<Reply> {
    // Reserved but never sent: the crash came first, so this is still the first attempt.
    if (op.last_dispatch_at === null) return this.dispatch(op, lease, rule, cancelled);
    const p = rule.provider;
    if (p.kind === "none") return this.escalate(op, lease, "this provider offers no key and no way to look the record up");
    if (op.attempts >= MAX_ATTEMPTS) return this.escalate(op, lease, "the retry limit was reached");

    if (p.kind === "key") {
      const pause = this.clock.sleep(POLL_MS[op.attempts - 1] ?? 10_000);
      await pause.done;
      if (this.clock.now() - op.first_dispatch_at! >= p.retentionMs) return this.escalate(op, lease, "the provider may have forgotten the key");
      return this.dispatch(op, lease, rule, cancelled);
    }

    const stopAt = Math.min(p.boundMs === undefined ? Infinity : op.last_dispatch_at + p.boundMs, this.clock.now() + this.contract.waitBudgetMs);
    for (let i = 0; ; i++) {
      const started = this.clock.now();
      const seen = await this.lookup(op, rule);
      if (seen.kind === "found") {
        if (!this.ledger.settle(op.op_id, lease, "committed", seen.result, "found by lookup", seen.ref)) return this.lost(op);
        return say("executed", `Confirmed by looking up record ${seen.ref}. It was not sent again.`, op.op_id, seen.result);
      }
      if (seen.kind === "ambiguous") return this.escalate(op, lease, seen.why);
      // Absence only counts if the lookup began after the bound had passed.
      if (p.boundMs !== undefined && seen.kind === "absent" && started >= op.last_dispatch_at + p.boundMs) return this.dispatch(op, lease, rule, cancelled);
      if (started >= stopAt) return this.escalate(op, lease, p.boundMs === undefined ? "no record is visible, but this provider gives no time limit after which that is proof" : "the outcome isn't settled yet");
      await this.clock.sleep(Math.max(1, Math.min(POLL_MS[i] ?? 10_000, stopAt - started))).done;
      if (!this.ledger.renew(op.op_id, lease, this.leaseMs)) return this.lost(op);
    }
  }

  private async lookup(op: Operation, rule: WriteTool): Promise<{ kind: "found"; ref: string; result: CallToolResult } | { kind: "absent" | "error" } | { kind: "ambiguous"; why: string }> {
    const p = rule.provider;
    if (p.kind !== "lookup") throw new Error("not a lookup provider");
    const original = JSON.parse(op.args_json) as Args;
    const raw = (name: string) => original[rule.identity[name]!.arg] ?? rule.identity[name]!.default;
    const timer = this.clock.sleep(this.contract.timeoutMs);
    let r: CallToolResult | undefined;
    try {
      r = await Promise.race([this.upstream.call(p.tool, Object.fromEntries(Object.entries(p.args).map(([arg, f]) => [arg, raw(f)])), {}), timer.done.then(() => undefined)]);
    } catch { r = undefined; } finally { timer.cancel(); }
    const records = r && !r.isError ? at(r.structuredContent, p.recordsAt) : undefined;
    if (!Array.isArray(records)) return { kind: "error" };

    const claimed = this.ledger.claimedRefs(op.op_id, op.tenant, op.family);
    const hits = records.filter((rec) => {
      if (claimed.has(String(at(rec, p.idField)))) return false;
      if (p.createdAtField && Number(at(rec, p.createdAtField)) < op.first_dispatch_at!) return false;
      return Object.entries(p.match).every(([name, m]) => {
        try { return normalize(m.normalize, at(rec, m.field)) === normalize(rule.identity[name]!.normalize, raw(name)); } catch { return false; }
      });
    });
    if (hits.length > 1) return { kind: "ambiguous", why: `${hits.length} matching records were found` };
    if (hits.length === 0) return { kind: "absent" };
    const ref = String(at(hits[0], p.idField));
    return { kind: "found", ref, result: { content: [], structuredContent: hits[0] as Record<string, unknown> } };
  }

  private escalate(op: Operation, lease: string, why: string): Reply {
    if (!this.ledger.settle(op.op_id, lease, "outcome_unknown", undefined, why)) return this.lost(op);
    return say("outcome_unknown", `${op.op_id} may or may not have happened: ${why}. Don't send it again, even in other words. A person must check the provider and record what they find. Until then, report it as not confirmed, not as done.`, op.op_id);
  }

  /** Another worker, a late response or a person settled this while we were waiting. Report the current record. */
  private lost(op: Operation): Reply {
    const cur = this.ledger.get(op.op_id)!;
    if (cur.state === "committed") return say("executed", `${op.op_id} is done.`, op.op_id, JSON.parse(cur.outcome_json!) as CallToolResult);
    if (cur.state === "not_executed") return say("not_executed", `${op.op_id} was not carried out.`, op.op_id);
    if (cur.state === "outcome_unknown") return say("outcome_unknown", `${op.op_id} still needs a person to check it.`, op.op_id);
    return say("in_flight", `${op.op_id} is being handled by another worker.`, op.op_id);
  }
}
