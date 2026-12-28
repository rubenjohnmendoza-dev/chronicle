/** Operator commands. Run by a person, never given to an agent. */
import { parseArgs } from "node:util";
import { Ledger } from "./ledger.ts";

const HELP = `Usage: node src/ops.ts <command> --ledger <file.db> --tenant <name>
  unknown                                   operations that a person must check
  show <operation>                          one operation and its history
  resolve <operation> committed|not_executed --by <name> --evidence <text>
  approvals                                 requests waiting for a decision
  approve|deny <request> --by <name>`;

export function run(argv: string[], out: (s: string) => void = console.log): number {
  const { values: v, positionals: [cmd, id, state] } = parseArgs({
    args: argv, allowPositionals: true,
    options: { ledger: { type: "string" }, tenant: { type: "string" }, by: { type: "string" }, evidence: { type: "string" } },
  });
  if (!cmd || !v.ledger || !v.tenant) { out(HELP); return 2; }
  const ledger = new Ledger(v.ledger);
  const time = (ms: number | null) => (ms === null ? "never" : new Date(ms).toISOString());
  try {
    switch (cmd) {
      case "unknown": {
        const ops = ledger.list(v.tenant).filter((o) => o.state === "outcome_unknown" || (o.state === "in_flight" && o.lease_until < Date.now()));
        for (const o of ops) out(`${o.op_id}  ${o.tool}  sent ${time(o.last_dispatch_at)}  ${o.args_json}`);
        out(`${ops.length} to check`);
        return 0;
      }
      case "show": {
        const o = ledger.get(id ?? "");
        if (!o || o.tenant !== v.tenant) { out("No such operation"); return 1; }
        out(`${o.op_id}  ${o.state}  ${o.tool}  attempts ${o.attempts}\n${o.args_json}`);
        for (const e of ledger.events(o.op_id)) out(`  ${time(e.at)}  ${e.kind}  ${e.detail}`);
        return 0;
      }
      case "resolve": {
        if ((state !== "committed" && state !== "not_executed") || !v.by || !v.evidence) { out(HELP); return 2; }
        const ok = ledger.resolve(v.tenant, id ?? "", state, v.by, v.evidence);
        out(ok ? `Recorded as ${state}` : "Not changed: only an operation with an unknown outcome can be resolved");
        return ok ? 0 : 1;
      }
      case "approvals":
        for (const a of ledger.approvals(v.tenant)) out(`${a.nonce}  ${a.tool}  for ${a.actor}  until ${time(a.expires_at)}\n  ${a.args_json}\n  ${a.reason}`);
        return 0;
      case "approve": case "deny": {
        if (!v.by) { out(HELP); return 2; }
        const ok = ledger.decide(v.tenant, id ?? "", cmd === "approve" ? "granted" : "denied", v.by);
        out(ok ? "Recorded" : "Not changed: no open request with that ID");
        return ok ? 0 : 1;
      }
      default: out(HELP); return 2;
    }
  } finally { ledger.close(); }
}

if (import.meta.main) process.exitCode = run(process.argv.slice(2));
