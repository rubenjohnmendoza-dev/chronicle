import assert from "node:assert/strict";
import { test } from "node:test";
import { contractFor } from "../bench/contracts.ts";
import { canonical, normalize } from "../src/canonical.ts";
import { contractSchema, deriveIntent, type Args, type WriteTool } from "../src/contract.ts";

const c = contractFor("key"), who = { tenant: "acme", actor: "a" };
const key = (args: Args, tool = "issue_refund", w = who) => deriveIntent(w, c.tools[tool] as WriteTool, args).key;
const base = { order_id: "ORD-1", amount: 120.5, note: "x" };

test("canonical JSON ignores key order and keeps array order", () => {
  assert.equal(canonical({ b: 1, a: { d: 1, c: 2 } }), canonical({ a: { c: 2, d: 1 }, b: 1 }));
  assert.notEqual(canonical([1, 2]), canonical([2, 1]));
  assert.throws(() => canonical(Number.NaN));
});

test("money has one form, and ambiguous amounts are refused", () => {
  for (const v of [120.5, "120.50", " 120.5 ", "120.500"]) assert.equal(normalize("money", v), "12050");
  assert.equal(normalize("money", "1,200"), "120000");
  assert.equal(normalize("money", "0.05"), "5");
  assert.equal(normalize("money", "-0"), "0");
  assert.equal(normalize("money", "-3"), "-300");
  for (const v of ["1,20", "$5", "1.005", "", "1e3", 0.1 + 0.2, true, null, ["5"]]) assert.throws(() => normalize("money", v), String(v));
});

test("other normalizers", () => {
  assert.equal(normalize("integer", "007"), "7");
  assert.throws(() => normalize("integer", "7.5"));
  assert.throws(() => normalize("trim", "  "));
  assert.throws(() => normalize("id_ignore_case", " "));
  assert.notEqual(normalize("exact", 1), normalize("exact", "1"));
  assert.notEqual(normalize("trim", "a"), normalize("trim", "A"));
});

test("a reworded request keeps its identity", () => {
  assert.equal(key(base), key({ order_id: " ord-1", amount: "120.50", note: "different words" }));
  assert.equal(key(base), key({ order_ref: "ORD-1", amount: 120.5 }, "credit_order"), "sibling tool in the same family");
});

test("a different resource, amount, actor or tenant is a different intent", () => {
  const all = [key(base), key({ ...base, order_id: "ORD-2" }), key({ ...base, amount: 120.51 }), key(base, "issue_refund", { ...who, actor: "b" }), key(base, "issue_refund", { ...who, tenant: "other" })];
  assert.equal(new Set(all).size, all.length);
});

test("a different family is a different intent", () => {
  const t = c.tools["issue_refund"] as WriteTool;
  assert.notEqual(deriveIntent(who, t, base).key, deriveIntent(who, { ...t, family: "invoice" }, base).key);
});

test("a missing identity field is refused, and a default fills in", () => {
  assert.throws(() => key({ amount: 1 }), /order_id/);
  const t = { ...(c.tools["issue_refund"] as WriteTool), identity: { cur: { arg: "currency", normalize: "upper" as const, default: "AUD" } } };
  assert.equal(deriveIntent(who, t, {}).key, deriveIntent(who, t, { currency: "aud" }).key);
});

test("unsafe contracts are rejected", () => {
  const raw = JSON.parse(JSON.stringify(contractFor("lookup")));
  const bad = (f: (x: any) => void) => { const x = structuredClone(raw); f(x); return contractSchema.safeParse(x).success; };
  assert.equal(bad(() => {}), true);
  assert.equal(bad((x) => { x.tools.credit_order.windowMs = 5; }), false, "family with two windows");
  assert.equal(bad((x) => { x.tools.credit_order.identity.amount.normalize = "trim"; }), false, "family with two normalizers");
  assert.equal(bad((x) => { x.tools.issue_refund.provider.tool = "credit_order"; }), false, "lookup that isn't a read");
  assert.equal(bad((x) => { x.tools.issue_refund.provider.match.nope = { field: "a", normalize: "trim" }; }), false, "unknown match field");
  assert.equal(bad((x) => { x.tools.issue_refund.identity = {}; }), false, "no identity fields");
  assert.equal(bad((x) => { x.tools.issue_refund.typo = 1; }), false, "unknown setting");
});
