import assert from "node:assert/strict";
import { test } from "node:test";
import { contractFor } from "../bench/contracts.ts";
import type { WriteTool } from "../src/contract.ts";
import { refund, rig } from "./helpers.ts";

function strict() {
  const c = contractFor("none");
  (c.tools["issue_refund"] as WriteTool).approval = "always";
  return c;
}
const nonceOf = (x: ReturnType<typeof rig>) => x.ledger.approvals("acme")[0]!.nonce;

test("nothing is sent until a person approves, and the approval works once", async () => {
  const x = rig("none", { contract: strict() });
  assert.equal((await x.call()).status, "approval_required");
  assert.equal(x.sent.length, 0);
  assert.equal(x.ledger.decide("acme", nonceOf(x), "granted", "Ana"), true);
  assert.equal((await x.call()).status, "executed");
  await x.clock.drive(x.clock.sleep(2 * 86_400_000).done);
  assert.equal((await x.call()).status, "approval_required", "used up");
  assert.equal(x.provider.effects.length, 1);
});

test("an approval covers only the exact arguments, tool and caller", async () => {
  const x = rig("none", { contract: strict() });
  await x.call();
  x.ledger.decide("acme", nonceOf(x), "granted", "Ana");
  assert.equal((await x.call({ ...refund, amount: 999 })).status, "approval_required");
  assert.equal((await x.call({ ...refund, note: "changed" })).status, "approval_required");
  for (const over of [{ actor: "mallory" }, { tenant: "beta" }]) {
    const y = rig("none", { clock: x.clock, ledger: x.ledger, contract: { ...strict(), ...over } });
    assert.equal((await y.call()).status, "approval_required");
  }
  const c = strict(); (c.tools["credit_order"] as WriteTool).approval = "always"; (c.tools["credit_order"] as WriteTool).identity = (c.tools["issue_refund"] as WriteTool).identity;
  const z = rig("none", { clock: x.clock, ledger: x.ledger, contract: c });
  assert.equal((await z.call(refund, "credit_order")).status, "approval_required");
  assert.equal(x.provider.effects.length, 0);
});

test("approvals expire, and can't be decided twice or by another tenant", async () => {
  const x = rig("none", { contract: strict() });
  await x.call();
  const n = nonceOf(x);
  assert.equal(x.ledger.decide("beta", n, "granted", "Eve"), false);
  assert.throws(() => x.ledger.decide("acme", n, "granted", ""));
  assert.equal(x.ledger.decide("acme", n, "granted", "Ana"), true);
  assert.equal(x.ledger.decide("acme", n, "denied", "Ana"), false);
  await x.clock.drive(x.clock.sleep(16 * 60_000).done);
  assert.equal((await x.call()).status, "approval_required");
  await x.clock.drive(x.clock.sleep(16 * 60_000).done);
  assert.equal(x.ledger.decide("acme", nonceOf2(x), "granted", "Ana"), false, "expired request");
  function nonceOf2(r: typeof x) { return (r.ledger.db.prepare("SELECT nonce FROM approvals WHERE status='requested'").get() as { nonce: string }).nonce; }
});

test("a repeat needs approval, and then happens exactly once with a new key", async () => {
  const x = rig("key");
  await x.call();
  const ask = () => x.clock.drive(x.engine.requestRepeat("issue_refund", refund, "two parcels", "r"));
  assert.equal((await ask()).status, "approval_required");
  assert.equal((await x.call()).status, "replayed", "asking isn't approving");
  x.ledger.decide("acme", nonceOf(x), "granted", "Ana");
  assert.equal((await x.call()).status, "executed");
  assert.equal((await x.call()).status, "replayed");
  assert.equal(x.provider.effects.length, 2);
});

test("after a repeat, lookup doesn't mistake the first record for the second", async () => {
  const x = rig("lookup", { behaviours: ["ok", "error"] });
  await x.call();
  await x.clock.drive(x.engine.requestRepeat("issue_refund", refund, "two parcels", "r"));
  x.ledger.decide("acme", nonceOf(x), "granted", "Ana");
  x.ledger.db.prepare("UPDATE operations SET first_dispatch_at = 0").run();
  assert.equal((await x.call()).status, "executed");
  assert.equal(x.provider.effects.length, 2);
});

test("an approval can't push through an unknown outcome", async () => {
  const x = rig("none", { behaviours: ["commit-then-silence"] });
  await x.call();
  await x.clock.drive(x.engine.requestRepeat("issue_refund", refund, "try again", "r"));
  x.ledger.decide("acme", nonceOf(x), "granted", "Ana");
  assert.equal((await x.call()).status, "outcome_unknown");
  assert.equal(x.provider.effects.length, 1);
});

test("asking through the client: yes, no and no answer", async () => {
  for (const [answer, status, effects] of [["granted", "executed", 1], ["denied", "refused", 0], ["unavailable", "approval_required", 0]] as const) {
    const x = rig("none", { contract: strict(), approver: async () => answer });
    assert.equal((await x.call()).status, status);
    assert.equal(x.provider.effects.length, effects);
  }
});

test("repeats can't be requested for reads or unlisted tools", async () => {
  const x = rig("lookup");
  for (const t of ["find_refunds", "nope"]) assert.equal((await x.engine.requestRepeat(t, {}, "x", "r")).status, "refused");
});
