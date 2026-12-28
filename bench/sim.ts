/** One simulated trial: an agent, a strategy, a faulty network and a provider, on a virtual clock. */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { normalize, sha256 } from "../src/canonical.ts";
import type { Args, deriveIntent } from "../src/contract.ts";
import { Engine, NotSent, type Clock, type Upstream } from "../src/engine.ts";
import { Ledger } from "../src/ledger.ts";
import { BOUND_MS, contractFor } from "./contracts.ts";
import { Provider, type Kind } from "./provider.ts";

export const KINDS: Kind[] = ["key", "lookup", "none"];
export const STRATEGIES = ["naive_retry", "per_call_key", "lookup_only", "exact_args_ledger", "intent_ledger"] as const;
export type Strategy = (typeof STRATEGIES)[number];
export const FAULTS = [
  "no_fault", "timeout_after_commit", "dropped_connection", "late_commit", "stale_read", "duplicate_from_agent",
  "worker_crash", "agent_replan", "replan_while_in_flight", "cancel_mid_flight",
  // Written to show where the ledger is expected to fail.
  "duplicate_at_provider", "separate_repeat", "split_replan",
] as const;
export type Fault = (typeof FAULTS)[number];

const NET_MS = 200, TIMEOUT_MS = 30_000, MAX_ATTEMPTS = 4, PAUSES = [1_000, 2_000, 5_000, 10_000];

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimClock implements Clock {
  t = 1_800_000_000_000;
  private timers: { at: number; seq: number; go: () => void }[] = [];
  private seq = 0;
  now = (): number => this.t;
  sleep(ms: number): { done: Promise<void>; cancel(): void } {
    let entry: (typeof this.timers)[number];
    const done = new Promise<void>((go) => { entry = { at: this.t + Math.ceil(ms), seq: this.seq++, go }; this.timers.push(entry); });
    return { done, cancel: () => { this.timers = this.timers.filter((x) => x !== entry); } };
  }
  /** Run until p settles, jumping straight to the next timer whenever nothing else can happen. */
  async drive<T>(p: Promise<T>): Promise<T> {
    let over = false;
    const q = p.finally(() => { over = true; });
    q.catch(() => {});
    for (;;) {
      await new Promise((r) => setImmediate(r));
      if (over) return q;
      this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = this.timers.shift();
      if (!next) throw new Error("the simulation is stuck");
      this.t = Math.max(this.t, next.at);
      next.go();
    }
  }
}

interface Plan { commits: boolean; answers: "yes" | "never" | "error"; delayMs: number; twice: boolean }
const CLEAN: Plan = { commits: true, answers: "yes", delayMs: 0, twice: false };

type Answer = { status: "success" | "unknown" | "in_flight" | "stopped"; text: string };
interface Harness { submit(tool: string, args: Args, callId: string): Promise<Answer>; kill(): void; cancel(): void }

const never = <T>(): Promise<T> => new Promise(() => {});

/** A clock and a network that stop dead when the worker is killed. */
function mortal(clock: Clock, up: Upstream) {
  const life = { dead: false };
  const guard = <T>(p: Promise<T>): Promise<T> => p.then((v) => (life.dead ? never<T>() : v), (e) => { if (life.dead) return never<T>(); throw e; });
  return {
    life,
    clock: { now: () => clock.now(), sleep: (ms: number) => { const s = clock.sleep(ms); return { done: guard(s.done), cancel: s.cancel }; } } satisfies Clock,
    up: { call: (t: string, a: Args, m: Record<string, unknown>) => (life.dead ? never<CallToolResult>() : guard(up.call(t, a, m))) } satisfies Upstream,
  };
}

function baseline(strategy: Strategy, kind: Kind, clock0: Clock, up0: Upstream): Harness {
  const { life, clock, up } = mortal(clock0, up0);
  const find = async (args: Args): Promise<boolean> => {
    const order = args["order_id"] ?? args["order_ref"];
    const r = await up.call("find_refunds", { order_id: order }, {});
    const rows = (r.structuredContent?.["refunds"] ?? []) as { amount: string }[];
    return rows.some((x) => x.amount === normalize("money", args["amount"]));
  };
  const looks = strategy === "lookup_only" && kind === "lookup";
  return {
    kill: () => { life.dead = true; },
    cancel: () => { life.dead = true; },
    async submit(tool, args, callId) {
      const sendArgs = strategy === "per_call_key" && kind === "key" ? { ...args, idempotency_key: callId } : args;
      if (looks && (await find(args))) return { status: "success", text: "already recorded" };
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        const timer = clock.sleep(TIMEOUT_MS), sentAt = clock.now();
        const r = await Promise.race([up.call(tool, sendArgs, {}).catch(() => undefined), timer.done.then(() => undefined)]);
        timer.cancel();
        if (r) return r.isError ? { status: "stopped", text: "error" } : { status: "success", text: JSON.stringify(r.content) };
        if (looks) {
          // Same patience as the ledger gets: keep looking until the provider's bound has passed.
          for (let k = 0; ; k++) {
            const began = clock.now();
            if (await find(args)) return { status: "success", text: "found by lookup" };
            if (began >= sentAt + BOUND_MS) break;
            await clock.sleep(Math.min(PAUSES[k] ?? 10_000, sentAt + BOUND_MS - began)).done;
          }
        } else await clock.sleep(PAUSES[i]!).done;
      }
      return { status: "unknown", text: "gave up after retries" };
    },
  };
}

const exactArgs: typeof deriveIntent = (who, tool, args) => ({ key: sha256({ ...who, family: tool.family, args }), family: tool.family, fields: {} });

function ledgered(strategy: Strategy, kind: Kind, clock0: Clock, up0: Upstream, ledger: Ledger): Harness {
  const { life, clock, up } = mortal(clock0, up0);
  let stop = new AbortController();
  const engine = new Engine({ contract: contractFor(kind), ledger, upstream: up, clock, ...(strategy === "exact_args_ledger" ? { derive: exactArgs } : {}) });
  return {
    kill: () => { life.dead = true; },
    cancel: () => { stop.abort(); stop = new AbortController(); },
    async submit(tool, args, callId) {
      const r = await engine.call(tool, args, callId, stop.signal);
      const status = r.status === "executed" || r.status === "replayed" ? "success" : r.status === "outcome_unknown" ? "unknown" : r.status === "in_flight" ? "in_flight" : "stopped";
      return { status, text: JSON.stringify(r.result.content) };
    },
  };
}

export interface Trial {
  /** Value moved beyond, or short of, what was intended, in units of one refund. */
  excess: number; short: boolean; unknown: boolean; recovered: boolean; silentWrong: boolean;
  extraTurns: number; extraChars: number; extraProviderCalls: number; elapsedMs: number;
}

export async function trial(strategy: Strategy, kind: Kind, fault: Fault, seed: number): Promise<Trial> {
  const rand = rng(seed);
  const logUniform = (lo: number, hi: number) => Math.exp(Math.log(lo) + rand() * (Math.log(hi) - Math.log(lo)));
  // Drawn in a fixed order, so every strategy meets the same scenario for the same seed.
  const cents = 100 + Math.floor(rand() * 50_000), orderNo = 1000 + Math.floor(rand() * 9000), coin = rand() < 0.5;
  const gapMs = logUniform(1_000, 600_000), lateMs = logUniform(5_000, 600_000), lagMs = logUniform(1_000, 600_000), cancelMs = 20 + rand() * (NET_MS - 40);
  const slowMs = logUniform(5_000, 110_000), soonMs = logUniform(1_000, 60_000);
  const reword = { note: rand() < 0.8, amount: rand() < 0.5, id: rand() < 0.3, tool: rand() < 0.3 };

  const clock = new SimClock(), provider = new Provider(kind, clock.now);
  if (fault === "stale_read") provider.lagMs = lagMs;
  const first: Plan =
    fault === "timeout_after_commit" || fault === "stale_read" ? { ...CLEAN, answers: "never" }
    : fault === "dropped_connection" ? { ...CLEAN, commits: coin, answers: "error" }
    : fault === "late_commit" ? { ...CLEAN, answers: "never", delayMs: lateMs }
    : fault === "replan_while_in_flight" ? { ...CLEAN, answers: "never", delayMs: slowMs }
    : fault === "worker_crash" || fault === "agent_replan" || fault === "split_replan" || fault === "cancel_mid_flight" ? { ...CLEAN, commits: coin, answers: "never" }
    : fault === "duplicate_at_provider" ? { ...CLEAN, twice: true }
    : CLEAN;
  let writes = 0;
  const network: Upstream = {
    async call(tool, args, _meta) {
      const plan = tool === "find_refunds" ? CLEAN : writes++ === 0 ? first : CLEAN;
      await clock.sleep(NET_MS / 2 + plan.delayMs).done;
      const r = plan.commits ? provider.handle(tool, args) : undefined;
      if (plan.twice) provider.handle(tool, args);
      if (plan.answers === "never") return never();
      await clock.sleep(NET_MS / 2).done;
      if (plan.answers === "error" || !r) throw new Error("connection lost");
      if (r.isError && r.structuredContent?.["code"] === "INVALID") throw new NotSent("invalid");
      return r;
    },
  };

  const ledger = strategy.endsWith("_ledger") ? new Ledger(":memory:", clock.now) : undefined;
  const boot = (): Harness => (ledger ? ledgered(strategy, kind, clock, network, ledger) : baseline(strategy, kind, clock, network));
  const amount = cents / 100;
  const args: Args = { order_id: `ORD-${orderNo}`, amount, note: "Parcel arrived damaged" };
  const reworded = (): [string, Args] => {
    const id = reword.id ? ` ord-${orderNo}` : `ORD-${orderNo}`, value = reword.amount ? amount.toFixed(2) : amount, note = reword.note ? "Customer reported broken item, refunding" : args["note"];
    return reword.tool ? ["credit_order", { order_ref: id, amount: value, note }] : ["issue_refund", { order_id: id, amount: value, note }];
  };

  let turns = 0, chars = 0, ids = 0;
  const begun = clock.now();
  const ask = async (h: Harness, tool: string, a: Args, callId = `call-${++ids}`): Promise<Answer> => {
    for (let i = 0; ; i++) {
      turns++;
      const r = await h.submit(tool, a, callId);
      if (turns > 1) chars += JSON.stringify({ tool, a }).length + r.text.length;
      if (r.status !== "in_flight" || i === 5) return r.status === "in_flight" ? { ...r, status: "unknown" } : r;
      await clock.sleep(30_000).done;
      callId = `call-${++ids}`;
    }
  };

  let intended = 1;
  const scenario = async (): Promise<Answer["status"]> => {
    let h = boot();
    switch (fault) {
      case "duplicate_from_agent": {
        const [a, b] = await Promise.all([ask(h, "issue_refund", args, "call-same"), ask(h, "issue_refund", args, "call-same")]);
        turns--; // the copy is the network's doing, not an extra step by the agent
        return a.status === "success" && b.status === "success" ? "success" : "unknown";
      }
      case "worker_crash":
        turns++; void h.submit("issue_refund", args, `call-${++ids}`);
        await clock.sleep(1_000).done;
        h.kill(); h = boot();
        await clock.sleep(gapMs).done;
        return (await ask(h, "issue_refund", args)).status;
      case "cancel_mid_flight": case "agent_replan": case "replan_while_in_flight": case "split_replan": {
        turns++; void h.submit("issue_refund", args, `call-${++ids}`);
        await clock.sleep(fault === "cancel_mid_flight" ? cancelMs : 10_000).done;
        h.cancel();
        if (!ledger) h = boot();
        await clock.sleep(fault === "replan_while_in_flight" ? soonMs : gapMs).done;
        if (fault === "cancel_mid_flight") return (await ask(h, "issue_refund", args)).status;
        if (fault === "agent_replan" || fault === "replan_while_in_flight") return (await ask(h, ...reworded())).status;
        const half = Math.floor(cents / 2);
        const a = await ask(h, "issue_refund", { ...args, amount: half / 100, note: "part 1" });
        const b = await ask(h, "issue_refund", { ...args, amount: (cents - half) / 100, note: "part 2" });
        return a.status === "success" && b.status === "success" ? "success" : "unknown";
      }
      case "separate_repeat": {
        intended = 2;
        const a = await ask(h, "issue_refund", args);
        await clock.sleep(gapMs).done;
        const b = await ask(h, "issue_refund", args);
        return a.status === "success" && b.status === "success" ? "success" : "unknown";
      }
      default: return (await ask(h, "issue_refund", args)).status;
    }
  };
  const status = await clock.drive(scenario());
  const elapsedMs = clock.now() - begun;
  // Let anything still in flight land before counting.
  await clock.drive(clock.sleep(3_600_000).done);
  ledger?.close();

  const moved = provider.effects.reduce((s, e) => s + Number(e.amount), 0), wanted = intended * cents;
  const right = moved === wanted;
  return {
    excess: Math.max(0, moved - wanted) / cents, short: moved < wanted, unknown: status !== "success",
    recovered: right && status === "success", silentWrong: !right && status === "success",
    extraTurns: turns - intended, extraChars: chars, extraProviderCalls: provider.calls - intended, elapsedMs,
  };
}
