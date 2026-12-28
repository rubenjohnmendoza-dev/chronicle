import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { contractFor } from "../bench/contracts.ts";
import { Provider, type Kind } from "../bench/provider.ts";
import { SimClock } from "../bench/sim.ts";
import type { Args, Contract } from "../src/contract.ts";
import { Engine, type Approver, type Upstream } from "../src/engine.ts";
import { Ledger } from "../src/ledger.ts";

export type Behaviour = "ok" | "commit-then-silence" | "silence" | "commit-then-error" | "error" | "slow";
export const refund = { order_id: "ORD-1", amount: 120.5, note: "damaged" };

/** An engine on a virtual clock. Each write uses the next behaviour, then "ok". */
export function rig(kind: Kind, o: { behaviours?: Behaviour[]; contract?: Contract; ledger?: Ledger; clock?: SimClock; provider?: Provider; approver?: Approver; slowMs?: number } = {}) {
  const clock = o.clock ?? new SimClock(), provider = o.provider ?? new Provider(kind, clock.now), queue = [...(o.behaviours ?? [])];
  const sent: { tool: string; args: Args; meta: Record<string, unknown> }[] = [];
  const upstream: Upstream = {
    async call(tool, args, meta): Promise<CallToolResult> {
      if (tool === "find_refunds") return provider.handle(tool, args);
      sent.push({ tool, args, meta });
      const b = queue.shift() ?? "ok";
      if (b === "slow") await clock.sleep(o.slowMs ?? 60_000).done;
      const r = b === "silence" || b === "error" ? undefined : provider.handle(tool, args);
      if (b === "silence" || b === "commit-then-silence") return new Promise(() => {});
      if (b === "error" || b === "commit-then-error") throw new Error("connection lost");
      return r!;
    },
  };
  const ledger = o.ledger ?? new Ledger(":memory:", clock.now), contract = o.contract ?? contractFor(kind);
  const engine = new Engine({ contract, ledger, upstream, clock, ...(o.approver ? { approver: o.approver } : {}) });
  let n = 0;
  return {
    clock, provider, sent, ledger, engine, contract,
    call: (args: Args = refund, tool = "issue_refund", signal?: AbortSignal) => clock.drive(engine.call(tool, args, `call-${++n}`, signal)),
  };
}
