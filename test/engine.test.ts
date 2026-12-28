import assert from "node:assert/strict";
import { test } from "node:test";
import { BOUND_MS, contractFor } from "../bench/contracts.ts";
import { Provider } from "../bench/provider.ts";
import { SimClock } from "../bench/sim.ts";
import { deriveIntent, type WriteTool } from "../src/contract.ts";
import { Engine } from "../src/engine.ts";
import { Ledger } from "../src/ledger.ts";
import { refund, rig } from "./helpers.ts";

const DAY = 86_400_000, reworded = { order_id: "ord-1", amount: "120.50", note: "other words" };
const text = (r: { result: { content: unknown } }) => JSON.stringify(r.result.content);

test("a re-planned request with a new call ID replays the first outcome", async () => {
  const x = rig("none");
  assert.equal((await x.call()).status, "executed");
  const again = await x.call(reworded);
  assert.equal(again.status, "replayed");
  assert.equal(again.result.isError, false);
  assert.match(text(again), /rf_1/);
  assert.match(text(again), /amount, note|note, amount/);
  assert.match(text(again), /not applied/);
  assert.equal(x.provider.effects.length, 1);
});

test("a sibling tool in the same family can't repeat the effect", async () => {
  const x = rig("none");
  await x.call();
  const r = await x.call({ order_ref: "ORD-1", amount: 120.5 }, "credit_order");
  assert.equal(r.status, "replayed");
  assert.match(text(r), /issue_refund/);
  assert.equal(x.provider.effects.length, 1);
});

test("different amounts both go through", async () => {
  const x = rig("none");
  await x.call(); await x.call({ ...refund, amount: 5 });
  assert.equal(x.provider.effects.length, 2);
});

test("key provider: every retry uses one key and the recorded arguments", async () => {
  const x = rig("key", { behaviours: ["commit-then-silence", "commit-then-error"] });
  const r = await x.call();
  assert.equal(r.status, "executed");
  assert.equal(x.sent.length, 3);
  assert.deepEqual(new Set(x.sent.map((s) => s.args["idempotency_key"])), new Set([r.opId]));
  assert.equal(x.provider.effects.length, 1);
});

test("key provider: a key can travel in _meta instead", async () => {
  const c = contractFor("key"), t = c.tools["issue_refund"] as WriteTool;
  t.provider = { kind: "key", in: "meta", name: "idempotency-key", retentionMs: DAY };
  const x = rig("key", { contract: c }), r = await x.call();
  assert.equal(x.sent[0]!.meta["idempotency-key"], r.opId);
  assert.equal("idempotency_key" in x.sent[0]!.args, false);
});

test("key provider: no resend once the provider may have forgotten the key", async () => {
  const x = rig("key", { behaviours: Array(4).fill("commit-then-silence") });
  assert.equal((await x.call()).status, "outcome_unknown");
  const sent = x.sent.length;
  await x.clock.drive(x.clock.sleep(2 * DAY).done);
  // Fewer than four attempts, so only the retention limit can stop this one.
  x.ledger.db.prepare("UPDATE operations SET attempts = 1").run();
  const r = await x.call();
  assert.equal(r.status, "outcome_unknown");
  assert.match(text(r), /forgotten/);
  assert.equal(x.sent.length, sent);
});

test("key provider: retries stop after four sends", async () => {
  const x = rig("key", { behaviours: Array(9).fill("silence") });
  assert.equal((await x.call()).status, "outcome_unknown");
  assert.equal(x.sent.length, 4);
});

test("lookup provider: a lost answer is found, not resent", async () => {
  const x = rig("lookup", { behaviours: ["commit-then-silence"] });
  const r = await x.call();
  assert.equal(r.status, "executed");
  assert.match(text(r), /rf_1/);
  assert.equal(x.sent.length, 1);
});

test("lookup provider: absence permits a resend only after the bound", async () => {
  const x = rig("lookup", { behaviours: ["error"] }), t0 = x.clock.now();
  const r = await x.call();
  assert.equal(r.status, "executed");
  assert.equal(x.sent.length, 2);
  assert.ok(x.clock.now() - t0 >= BOUND_MS);
  assert.equal(x.provider.effects.length, 1);
});

test("lookup provider: a stale read inside the bound doesn't cause a duplicate", async () => {
  const x = rig("lookup", { behaviours: ["commit-then-silence"] });
  x.provider.lagMs = BOUND_MS - 5_000;
  assert.equal((await x.call()).status, "executed");
  assert.equal(x.provider.effects.length, 1);
});

test("lookup provider: with no stated bound, absence never permits a resend", async () => {
  const c = contractFor("lookup");
  for (const t of Object.values(c.tools)) if (t.effect === "write" && t.provider.kind === "lookup") delete t.provider.boundMs;
  const x = rig("lookup", { contract: c, behaviours: ["error"] });
  const r = await x.call();
  assert.equal(r.status, "outcome_unknown");
  assert.match(text(r), /no time limit/);
  assert.equal(x.sent.length, 1);
});

test("lookup provider: waiting stops at the wait budget, and a later call finishes the job", async () => {
  const x = rig("lookup", { contract: { ...contractFor("lookup"), waitBudgetMs: 5_000 }, behaviours: ["error"] });
  assert.equal((await x.call()).status, "outcome_unknown");
  await x.clock.drive(x.clock.sleep(BOUND_MS).done);
  assert.equal((await x.call()).status, "executed");
  assert.equal(x.provider.effects.length, 1);
});

test("lookup provider: a failed lookup is not proof of absence", async () => {
  const x = rig("lookup", { behaviours: ["error"] }), handle = x.provider.handle.bind(x.provider);
  x.provider.handle = (t, a) => (t === "find_refunds" ? { content: [], isError: true } : handle(t, a));
  assert.equal((await x.call()).status, "outcome_unknown");
  assert.equal(x.sent.length, 1);
});

test("lookup provider: someone else's older or other record isn't taken as ours", async () => {
  const x = rig("lookup", { behaviours: ["error"] });
  x.provider.handle("issue_refund", refund); // made outside Chronicle, earlier
  await x.clock.drive(x.clock.sleep(1_000).done);
  x.provider.handle("issue_refund", { ...refund, amount: 7 });
  await x.call();
  assert.equal(x.provider.effects.length, 3);
});

test("lookup provider: two matching records need a person", async () => {
  const x = rig("lookup", { behaviours: ["commit-then-error"] }), handle = x.provider.handle.bind(x.provider);
  x.provider.handle = (t, a) => { if (t === "issue_refund") handle(t, a); return handle(t, a); };
  const r = await x.call();
  assert.equal(r.status, "outcome_unknown");
  assert.match(text(r), /2 matching/);
});

test("no key and no lookup: an unknown outcome is never retried, however it is reworded", async () => {
  const x = rig("none", { behaviours: ["silence"] });
  assert.equal((await x.call()).status, "outcome_unknown");
  for (const a of [refund, reworded]) assert.equal((await x.call(a)).status, "outcome_unknown");
  await x.clock.drive(x.clock.sleep(10 * DAY).done);
  assert.equal((await x.call()).status, "outcome_unknown", "an unknown outcome doesn't expire with the window");
  assert.equal(x.sent.length, 1);
});

test("a person can settle an unknown outcome either way", async () => {
  for (const [found, status, effects] of [["committed", "replayed", 1], ["not_executed", "executed", 1]] as const) {
    const x = rig("none", { behaviours: [found === "committed" ? "commit-then-silence" : "silence"] });
    const { opId } = await x.call();
    assert.throws(() => x.ledger.resolve("acme", opId!, found, " ", "seen"));
    assert.throws(() => x.ledger.resolve("acme", opId!, found, "Ana", ""));
    assert.equal(x.ledger.resolve("other-tenant", opId!, found, "Ana", "dashboard"), false);
    assert.equal(x.ledger.resolve("acme", opId!, found, "Ana", "dashboard"), true);
    assert.equal(x.ledger.resolve("acme", opId!, found, "Ana", "dashboard"), false, "only once");
    assert.equal((await x.call()).status, status);
    assert.equal(x.provider.effects.length, effects);
  }
});

test("a stated refusal is final only for errors the contract lists", async () => {
  const x = rig("none");
  const missing = { ...refund, order_id: "MISSING-1" };
  assert.equal((await x.call(missing)).status, "not_executed");
  assert.equal((await x.call(missing)).status, "not_executed");
  assert.equal(x.sent.length, 2, "nothing happened, so it may be tried again");
  const c = contractFor("none");
  (c.tools["issue_refund"] as WriteTool).definiteErrors = [];
  assert.equal((await rig("none", { contract: c }).call(missing)).status, "outcome_unknown");
});

test("a refusal of a retry doesn't erase an earlier attempt", async () => {
  const x = rig("key", { behaviours: ["commit-then-error"] }), handle = x.provider.handle.bind(x.provider);
  let n = 0;
  x.provider.handle = (t, a) => (++n === 1 ? handle(t, a) : { content: [], isError: true, structuredContent: { code: "INVALID" } });
  assert.equal((await x.call()).status, "outcome_unknown");
});

test("two copies at the same moment cause one effect", async () => {
  const x = rig("none");
  const both = await x.clock.drive(Promise.all([x.engine.call("issue_refund", refund, "same"), x.engine.call("issue_refund", reworded, "same")]));
  assert.deepEqual(both.map((r) => r.status).sort(), ["executed", "replayed"]);
  assert.equal(x.provider.effects.length, 1);
});

test("a second copy waits only for the wait budget, or until it is cancelled", async () => {
  const x = rig("none", { behaviours: ["slow"], slowMs: 20_000, contract: { ...contractFor("none"), waitBudgetMs: 5_000 } });
  const first = x.engine.call("issue_refund", refund, "one"), t0 = x.clock.now();
  const second = await x.call(reworded);
  assert.equal(second.status, "in_flight");
  assert.equal(second.result.isError, true);
  assert.equal(x.clock.now() - t0, 5_000);
  const stop = new AbortController();
  stop.abort();
  assert.equal((await x.call(reworded, "issue_refund", stop.signal)).status, "in_flight");
  assert.equal(x.clock.now() - t0, 5_000, "a cancelled call doesn't wait");
  assert.equal((await x.clock.drive(first)).status, "executed");
  assert.equal(x.provider.effects.length, 1);
});

test("a late success settles an unknown outcome", async () => {
  const x = rig("none", { behaviours: ["slow"] });
  assert.equal((await x.call()).status, "outcome_unknown");
  await x.clock.drive(x.clock.sleep(120_000).done);
  assert.equal((await x.call()).status, "replayed");
  assert.equal(x.provider.effects.length, 1);
});

test("cancelling stops new sends", async () => {
  const x = rig("key", { behaviours: ["silence"] }), stop = new AbortController();
  stop.abort();
  assert.equal((await x.call(refund, "issue_refund", stop.signal)).status, "not_executed", "nothing left, so nothing is unknown");
  assert.equal(x.sent.length, 0);
  const y = rig("key", { behaviours: ["error"] }), mid = new AbortController(), p = y.engine.call("issue_refund", refund, "c", mid.signal);
  await new Promise((r) => setImmediate(r));
  mid.abort();
  assert.equal((await y.clock.drive(p)).status, "outcome_unknown");
  assert.equal(y.sent.length, 1);
  assert.equal((await y.call()).status, "executed");
  assert.equal(y.provider.effects.length, 1);
});

test("crash after sending: the next worker waits for the lease, then recovers", async () => {
  const clock = new SimClock(), ledger = new Ledger(":memory:", clock.now), provider = new Provider("lookup", clock.now);
  const dead = new Engine({ contract: contractFor("lookup"), ledger, clock: { now: clock.now, sleep: () => ({ done: new Promise(() => {}), cancel() {} }) }, upstream: { call: (t, a) => { provider.handle(t, a); return new Promise(() => {}); } } });
  void dead.call("issue_refund", refund, "one");
  const x = rig("lookup", { clock, ledger, provider });
  const t0 = clock.now();
  assert.equal((await x.call(reworded)).status, "executed", "one call is enough");
  assert.ok(clock.now() - t0 >= 40_000, "it waited for the dead worker's lease");
  assert.equal(provider.effects.length, 1);
  assert.equal(x.sent.length, 0);
});

test("crash before sending: the operation is simply sent", async () => {
  const x = rig("none"), intent = deriveIntent(x.contract, x.contract.tools["issue_refund"] as WriteTool, refund);
  x.ledger.begin({ tenant: "acme", actor: "support-agent", tool: "issue_refund", args: refund, callId: "c" }, intent, { windowMs: DAY, leaseMs: 1_000, approvalAlways: false });
  await x.clock.drive(x.clock.sleep(5_000).done);
  assert.equal((await x.call()).status, "executed");
});

test("a worker that lost its lease can't send or settle", () => {
  const clock = new SimClock(), l = new Ledger(":memory:", clock.now), c = contractFor("none");
  const intent = deriveIntent(c, c.tools["issue_refund"] as WriteTool, refund), call = { tenant: "acme", actor: "support-agent", tool: "issue_refund", args: refund, callId: "c" }, opt = { windowMs: DAY, leaseMs: 1_000, approvalAlways: false };
  const a = l.begin(call, intent, opt); assert.ok(a.kind === "execute");
  clock.t += 5_000;
  const b = l.begin(call, intent, opt); assert.ok(b.kind === "recover");
  assert.equal(l.dispatched(a.op.op_id, a.lease, 1_000), false);
  assert.equal(l.settle(a.op.op_id, a.lease, "not_executed", undefined, "x"), false);
  assert.equal(l.renew(a.op.op_id, a.lease, 1_000), false);
  assert.equal(l.dispatched(a.op.op_id, b.lease, 1_000), true);
});

test("the send is recorded before it leaves", async () => {
  const x = rig("none");
  let state: unknown;
  const handle = x.provider.handle.bind(x.provider);
  x.provider.handle = (t, a) => { state = { ...x.ledger.list("acme")[0] }; return handle(t, a); };
  await x.call();
  assert.equal((state as { attempts: number }).attempts, 1);
  assert.notEqual((state as { last_dispatch_at: number }).last_dispatch_at, null);
});

test("the same intent is allowed again after the window, with a new key", async () => {
  const x = rig("key"), a = await x.call();
  await x.clock.drive(x.clock.sleep(DAY - 60_000).done);
  assert.equal((await x.call()).status, "replayed");
  await x.clock.drive(x.clock.sleep(120_000).done);
  const b = await x.call();
  assert.equal(b.status, "executed");
  assert.notEqual(a.opId, b.opId);
  assert.equal(x.provider.effects.length, 2);
});

test("tenants and actors don't see each other's outcomes", async () => {
  const x = rig("none");
  await x.call();
  for (const over of [{ tenant: "beta" }, { actor: "other-agent" }]) {
    const y = rig("none", { clock: x.clock, ledger: x.ledger, contract: contractFor("none", over) });
    assert.equal((await y.call()).status, "executed");
  }
});

test("unlisted tools and incomplete requests are refused before anything is sent", async () => {
  const x = rig("none");
  assert.equal((await x.call({}, "delete_everything")).status, "refused");
  assert.equal((await x.call({ amount: 5 })).status, "refused");
  assert.equal((await x.call({ order_id: "ORD-1", amount: "1,20" })).status, "refused");
  assert.equal(x.sent.length, 0);
});

test("reads pass straight through", async () => {
  const x = rig("lookup"), r = await x.call({ order_id: "ORD-1" }, "find_refunds");
  assert.deepEqual(r.result.structuredContent, { refunds: [] });
  assert.equal(x.ledger.list("acme").length, 0);
});

test("the ledger survives closing and reopening", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "chronicle-")), file = join(dir, "l.db"), clock = new SimClock();
  const x = rig("none", { clock, ledger: new Ledger(file, clock.now) });
  await x.call(); x.ledger.close();
  const y = rig("none", { clock, ledger: new Ledger(file, clock.now) });
  assert.equal((await y.call(reworded)).status, "replayed");
  y.ledger.close(); rmSync(dir, { recursive: true });
});
