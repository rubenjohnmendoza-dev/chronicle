import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { canonical, sha256 } from "./canonical.ts";
import type { Args, Intent } from "./contract.ts";

export type State = "in_flight" | "committed" | "not_executed" | "outcome_unknown";

export interface Operation {
  op_id: string; tenant: string; actor: string; family: string; intent_key: string; epoch: number;
  tool: string; args_json: string; args_hash: string; state: State; attempts: number;
  created_at: number; first_dispatch_at: number | null; last_dispatch_at: number | null; settled_at: number | null;
  lease_token: string | null; lease_until: number; outcome_json: string | null; provider_ref: string | null;
}

export interface Approval {
  nonce: string; tenant: string; actor: string; tool: string; args_hash: string; args_json: string; reason: string;
  status: "requested" | "granted" | "denied" | "used"; created_at: number; expires_at: number;
  decided_by: string | null; decided_at: number | null; used_at: number | null; op_id: string | null;
}

export interface Call { tenant: string; actor: string; tool: string; args: Args; callId: string }

export type Begin =
  | { kind: "execute" | "recover"; op: Operation; lease: string }
  | { kind: "replay" | "in_flight"; op: Operation }
  | { kind: "approval_required"; op?: Operation };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS operations (
  op_id TEXT PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL, family TEXT NOT NULL,
  intent_key TEXT NOT NULL, epoch INTEGER NOT NULL, tool TEXT NOT NULL, args_json TEXT NOT NULL, args_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('in_flight','committed','not_executed','outcome_unknown')),
  attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, first_dispatch_at INTEGER, last_dispatch_at INTEGER,
  settled_at INTEGER, lease_token TEXT, lease_until INTEGER NOT NULL, outcome_json TEXT, provider_ref TEXT,
  UNIQUE (intent_key, epoch)) STRICT;
CREATE TABLE IF NOT EXISTS approvals (
  nonce TEXT PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL, tool TEXT NOT NULL, args_hash TEXT NOT NULL,
  args_json TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('requested','granted','denied','used')),
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, decided_by TEXT, decided_at INTEGER, used_at INTEGER, op_id TEXT) STRICT;
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY, op_id TEXT, at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL) STRICT;`;

export class Ledger {
  readonly db: DatabaseSync;
  readonly now: () => number;

  constructor(path: string, now: () => number = Date.now) {
    this.db = new DatabaseSync(path);
    this.now = now;
    this.db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    this.db.exec(SCHEMA);
  }

  close(): void { this.db.close(); }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  event(opId: string | null, kind: string, detail: unknown = {}): void {
    this.db.prepare("INSERT INTO events (op_id, at, kind, detail) VALUES (?,?,?,?)").run(opId, this.now(), kind, canonical(detail));
  }

  get(opId: string): Operation | undefined {
    return this.db.prepare("SELECT * FROM operations WHERE op_id = ?").get(opId) as Operation | undefined;
  }

  list(tenant: string, state?: State): Operation[] {
    return this.db.prepare("SELECT * FROM operations WHERE tenant = ? AND (? IS NULL OR state = ?) ORDER BY created_at, op_id").all(tenant, state ?? null, state ?? null) as unknown as Operation[];
  }

  events(opId: string): { at: number; kind: string; detail: string }[] {
    return this.db.prepare("SELECT at, kind, detail FROM events WHERE op_id = ? ORDER BY seq").all(opId) as never;
  }

  /** Decide, in one transaction, what one call may do. Only "execute" and "recover" hand out a lease. */
  begin(call: Call, intent: Intent, opt: { windowMs: number; leaseMs: number; approvalAlways: boolean }): Begin {
    return this.tx(() => {
      const now = this.now();
      const last = this.db.prepare("SELECT * FROM operations WHERE intent_key = ? ORDER BY epoch DESC LIMIT 1").get(intent.key) as Operation | undefined;
      if (last) {
        this.event(last.op_id, "call", { call_id: call.callId, tool: call.tool, args_hash: sha256(call.args) });
        if (last.state === "in_flight" && last.lease_until > now) return { kind: "in_flight", op: last };
        if (last.state === "in_flight" || last.state === "outcome_unknown") {
          const lease = this.takeLease(last.op_id, opt.leaseMs);
          return { kind: "recover", op: this.get(last.op_id)!, lease };
        }
        if (last.state === "committed" && now - last.settled_at! < opt.windowMs) {
          // Inside the window, only a person can say that this is a second, separate intention.
          if (!this.useApproval(call, last.op_id)) return { kind: "replay", op: last };
          return this.open(call, intent, last.epoch + 1, opt.leaseMs);
        }
      }
      if (opt.approvalAlways && !this.useApproval(call, null)) return { kind: "approval_required", op: last };
      return this.open(call, intent, (last?.epoch ?? 0) + 1, opt.leaseMs);
    });
  }

  private open(call: Call, intent: Intent, epoch: number, leaseMs: number): Begin {
    const op_id = `op_${sha256({ intent: intent.key, epoch }).slice(0, 32)}`;
    const now = this.now(), lease = randomBytes(12).toString("hex");
    this.db.prepare(`INSERT INTO operations (op_id, tenant, actor, family, intent_key, epoch, tool, args_json, args_hash, state, created_at, lease_token, lease_until)
      VALUES (?,?,?,?,?,?,?,?,?,'in_flight',?,?,?)`).run(op_id, call.tenant, call.actor, intent.family, intent.key, epoch, call.tool, canonical(call.args), sha256(call.args), now, lease, now + leaseMs);
    this.event(op_id, "opened", { call_id: call.callId, fields: intent.fields, epoch });
    return { kind: "execute", op: this.get(op_id)!, lease };
  }

  private takeLease(opId: string, leaseMs: number): string {
    const lease = randomBytes(12).toString("hex");
    this.db.prepare("UPDATE operations SET state = 'in_flight', lease_token = ?, lease_until = ? WHERE op_id = ?").run(lease, this.now() + leaseMs, opId);
    return lease;
  }

  /** Extend the lease. False means another worker took over, and this one must stop. */
  renew(opId: string, lease: string, leaseMs: number): boolean {
    return this.db.prepare("UPDATE operations SET lease_until = ? WHERE op_id = ? AND lease_token = ? AND state = 'in_flight'").run(this.now() + leaseMs, opId, lease).changes === 1;
  }

  /** Written to disk before the request leaves, so a crash can never hide that it may have been sent. */
  dispatched(opId: string, lease: string, leaseMs: number): boolean {
    const now = this.now();
    const ok = this.db.prepare(`UPDATE operations SET attempts = attempts + 1, first_dispatch_at = COALESCE(first_dispatch_at, ?), last_dispatch_at = ?, lease_until = ?
      WHERE op_id = ? AND lease_token = ? AND state = 'in_flight'`).run(now, now, now + leaseMs, opId, lease).changes === 1;
    if (ok) this.event(opId, "dispatched");
    return ok;
  }

  /** Record an outcome. With a lease, only its holder may do it. */
  settle(opId: string, lease: string, state: Exclude<State, "in_flight">, outcome: unknown, why: string, providerRef: string | null = null): boolean {
    return this.tx(() => {
      const ok = this.db.prepare(`UPDATE operations SET state = ?, outcome_json = ?, provider_ref = ?, settled_at = ?, lease_token = NULL, lease_until = 0
        WHERE op_id = ? AND lease_token = ? AND state = 'in_flight'`).run(state, outcome === undefined ? null : canonical(outcome), providerRef, this.now(), opId, lease).changes === 1;
      if (ok) this.event(opId, state, { why });
      return ok;
    });
  }

  /** A success that arrives after the caller stopped waiting still settles an unsettled operation. */
  settleLate(opId: string, outcome: unknown, providerRef: string | null = null): boolean {
    return this.tx(() => {
      const ok = this.db.prepare(`UPDATE operations SET state = 'committed', outcome_json = ?, provider_ref = ?, settled_at = ?, lease_token = NULL, lease_until = 0
        WHERE op_id = ? AND state IN ('in_flight','outcome_unknown')`).run(canonical(outcome), providerRef, this.now(), opId).changes === 1;
      if (ok) this.event(opId, "committed", { why: "late response" });
      return ok;
    });
  }

  /** A person records what they found at the provider. Allowed only while the outcome is unknown. */
  resolve(tenant: string, opId: string, state: "committed" | "not_executed", by: string, evidence: string): boolean {
    if (!by.trim() || !evidence.trim()) throw new Error("A name and evidence are required");
    return this.tx(() => {
      const outcome = state === "committed" ? canonical({ content: [{ type: "text", text: `Confirmed by ${by}: ${evidence}` }] }) : null;
      const ok = this.db.prepare(`UPDATE operations SET state = ?, outcome_json = ?, settled_at = ? WHERE op_id = ? AND tenant = ? AND state = 'outcome_unknown'`).run(state, outcome, this.now(), opId, tenant).changes === 1;
      if (ok) this.event(opId, "resolved_by_person", { state, by, evidence });
      return ok;
    });
  }

  /** Provider records already tied to another operation can't also prove this one. */
  claimedRefs(opId: string, tenant: string, family: string): Set<string> {
    const rows = this.db.prepare("SELECT provider_ref FROM operations WHERE tenant = ? AND family = ? AND op_id <> ? AND provider_ref IS NOT NULL").all(tenant, family, opId) as { provider_ref: string }[];
    return new Set(rows.map((r) => r.provider_ref));
  }

  // --- Approvals: bound to one tool, one exact set of arguments, one caller, one use ---

  requestApproval(call: Call, reason: string, ttlMs: number): Approval {
    const hash = sha256(call.args), now = this.now();
    const open = this.db.prepare("SELECT * FROM approvals WHERE tenant=? AND actor=? AND tool=? AND args_hash=? AND status IN ('requested','granted') AND expires_at > ?").get(call.tenant, call.actor, call.tool, hash, now) as Approval | undefined;
    if (open) return open;
    const nonce = randomBytes(16).toString("hex");
    this.db.prepare("INSERT INTO approvals (nonce, tenant, actor, tool, args_hash, args_json, reason, status, created_at, expires_at) VALUES (?,?,?,?,?,?,?,'requested',?,?)")
      .run(nonce, call.tenant, call.actor, call.tool, hash, canonical(call.args), reason, now, now + ttlMs);
    this.event(null, "approval_requested", { nonce, tool: call.tool, reason });
    return this.approval(nonce)!;
  }

  approval(nonce: string): Approval | undefined {
    return this.db.prepare("SELECT * FROM approvals WHERE nonce = ?").get(nonce) as Approval | undefined;
  }

  approvals(tenant: string): Approval[] {
    return this.db.prepare("SELECT * FROM approvals WHERE tenant = ? AND status = 'requested' AND expires_at > ? ORDER BY created_at").all(tenant, this.now()) as unknown as Approval[];
  }

  decide(tenant: string, nonce: string, decision: "granted" | "denied", by: string): boolean {
    if (!by.trim()) throw new Error("A name is required");
    const ok = this.db.prepare("UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE nonce = ? AND tenant = ? AND status = 'requested' AND expires_at > ?").run(decision, by, this.now(), nonce, tenant, this.now()).changes === 1;
    if (ok) this.event(null, `approval_${decision}`, { nonce, by });
    return ok;
  }

  private useApproval(call: Call, opId: string | null): boolean {
    const now = this.now();
    const a = this.db.prepare("SELECT nonce FROM approvals WHERE tenant=? AND actor=? AND tool=? AND args_hash=? AND status='granted' AND expires_at > ? LIMIT 1").get(call.tenant, call.actor, call.tool, sha256(call.args), now) as { nonce: string } | undefined;
    if (!a) return false;
    this.db.prepare("UPDATE approvals SET status='used', used_at=?, op_id=? WHERE nonce=? AND status='granted'").run(now, opId, a.nonce);
    this.event(opId, "approval_used", { nonce: a.nonce });
    return true;
  }
}
