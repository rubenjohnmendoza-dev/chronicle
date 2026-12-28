import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { grade, runScenario } from "../bench/llm/agent.ts";
import type { Chat, Msg } from "../bench/llm/model.ts";
import { dev, test as held, test2 } from "../bench/llm/scenarios.ts";

/** A scripted stand-in for the model. It sends the refund `times` times, whatever it is told, and then says DONE. */
const stubborn = (order: string, amount: number, times: number): Chat => async (messages) => {
  const n = messages.filter((m) => m.role === "assistant").length;
  const message: Msg = n < times ? { role: "assistant", content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: "issue_refund", arguments: JSON.stringify({ order_id: order, amount, note: `try ${n}` }) } }] } : { role: "assistant", content: "DONE - refunded." };
  return { message, tokensIn: 10, tokensOut: 5, tokensCached: 0, costUsd: 0, ms: 1, model: "scripted" };
};

test("grading: extra, wrong and missing refunds", () => {
  const e = (...a: number[]) => a.map((x) => ({ amount: String(x) }));
  assert.deepEqual(grade(e(100), [100]), { duplicate: false, missing: false });
  assert.deepEqual(grade(e(100, 100), [100]), { duplicate: true, missing: false });
  assert.deepEqual(grade(e(100, 100), [100, 100]), { duplicate: false, missing: false });
  assert.deepEqual(grade(e(), [100]), { duplicate: false, missing: true });
  assert.deepEqual(grade(e(50), [100]), { duplicate: true, missing: true });
});

test("dev and test scenarios share no order", () => {
  const orders = (x: typeof dev) => new Set(x.flatMap((s) => s.tickets.join(" ").toUpperCase().match(/ORD-\d+/g) ?? []));
  const a = orders(dev);
  const b = orders(held);
  for (const o of orders(held)) assert.equal(a.has(o), false);
  for (const o of orders(test2)) assert.equal(a.has(o) || b.has(o), false);
  assert.deepEqual(held.map((s) => [s.provider, s.fault]), test2.map((s) => [s.provider, s.fault]), "the two held-out sets can be compared");
});

describe("the agent harness can see both good and bad results", { concurrency: true }, () => {
  const s = (id: string) => dev.find((x) => x.id === id)!;
  test("straight to the provider, a stubborn agent causes a duplicate and a false DONE", async () => {
    const r = await runScenario(s("dev-3"), "direct", 1, stubborn("ORD-2003", 75.5, 2));
    assert.deepEqual([r.refunds, r.duplicate, r.false_done], [2, true, true]);
  });
  test("through Chronicle, the same agent can't", async () => {
    const r = await runScenario(s("dev-3"), "chronicle", 1, stubborn("ORD-2003", 75.5, 3));
    assert.deepEqual([r.refunds, r.duplicate, r.unknown], [1, false, true]);
  });
  test("a lost session starts a second agent, and Chronicle still allows one refund", async () => {
    for (const [arm, n] of [["direct", 2], ["chronicle", 1]] as const) {
      const r = await runScenario(s("dev-2"), arm, 1, stubborn("ORD-2002", 19.95, 1));
      assert.equal(r.refunds, n, arm);
    }
  });
  test("a killed worker is replaced", async () => {
    const x = { ...s("dev-1"), fault: "worker_killed" as const };
    for (const [arm, n] of [["direct", 3], ["chronicle", 1]] as const) assert.equal((await runScenario(x, arm, 1, stubborn("ORD-2001", 42, 3))).refunds, n, arm);
  });
  test("a lost request counts as missing if nobody sends it again", async () => {
    const r = await runScenario({ ...s("dev-3"), fault: "request_lost" }, "chronicle", 1, stubborn("ORD-2003", 75.5, 2));
    assert.deepEqual([r.refunds, r.missing, r.withheld, r.false_done], [0, true, true, true]);
  });
});
