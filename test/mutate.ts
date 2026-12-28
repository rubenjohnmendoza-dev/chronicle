/** Sabotage check: break one safeguard at a time in a copy, and require a test to fail. */
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";

type Mutant = [name: string, file: string, from: string, to: string];
const C = "src/canonical.ts", K = "src/contract.ts", L = "src/ledger.ts", E = "src/engine.ts", P = "src/proxy.ts", O = "src/ops.ts";
const mutants: Mutant[] = [
  // Intent hashing
  ["identity includes the call ID (tenant slot randomised)", K, "tenant: who.tenant, actor", "tenant: who.tenant + Math.random(), actor"],
  ["identity ignores the tenant", K, "tenant: who.tenant, actor", "tenant: 0, actor"],
  ["identity ignores the actor", K, "actor: who.actor,", "actor: 0,"],
  ["identity ignores the family", K, "family: tool.family, fields })", "fields })"],
  ["identity ignores the fields", K, "family: tool.family, fields })", "family: tool.family })"],
  ["identity uses all arguments", K, "family: tool.family, fields })", "family: tool.family, fields: args })"],
  ["missing identity field is accepted", K, "if (raw === undefined) throw", "if (raw === undefined) continue; if (false) throw"],
  ["family tools may disagree", K, "if (seen !== undefined && seen !== shape)", "if (false)"],
  ["lookup tool may be a write", K, 'c.tools[t.provider.tool]?.effect !== "read"', "false"],
  ["lookup may use unknown fields", K, "if (!t.identity[k])", "if (false)"],
  ["canonical JSON keeps key order", C, "(a < b ? -1 : a > b ? 1 : 0)", "0"],
  ["money isn't scaled", C, 'm[2]! + fraction.padEnd(2, "0")', "m[2]! + fraction"],
  ["money drops extra decimals", C, "if (fraction.length > 2) throw", "if (false) throw"],
  ["money accepts any comma", C, "/^-?\\d{1,3}(,\\d{3})+(\\.\\d+)?$/.test(text)", "true"],
  ["IDs aren't case-folded", C, "return text.toUpperCase();", "return text;"],
  ["text isn't trimmed", C, '.normalize("NFKC").trim()', '.normalize("NFKC")'],
  // Deduplication
  ["committed operations aren't replayed", L, 'last.state === "committed" && now', "false && now"],
  ["the window never ends", L, "now - last.settled_at! < opt.windowMs", "true"],
  ["a running operation isn't respected", L, 'last.state === "in_flight" && last.lease_until > now', "false"],
  ["an unknown outcome opens a new operation", L, 'last.state === "in_flight" || last.state === "outcome_unknown"', 'last.state === "in_flight"'],
  ["each repeat gets the same key", L, "sha256({ intent: intent.key, epoch })", "sha256({ intent: intent.key, epoch: 1 })"],
  ["the send isn't recorded first", E, "if (!this.ledger.dispatched(op.op_id, lease, this.leaseMs)) return this.lost(op);", "queueMicrotask(() => this.ledger.dispatched(op.op_id, lease, this.leaseMs));"],
  ["a lost lease can still send", L, "WHERE op_id = ? AND lease_token = ? AND state = 'in_flight'`).run(now, now", "WHERE op_id = ? AND (lease_token = ? OR 1)`).run(now, now"],
  ["a lost lease can still settle", L, "settled_at = ?, lease_token = NULL, lease_until = 0\n        WHERE op_id = ? AND lease_token = ? AND state", "settled_at = ?, lease_token = NULL, lease_until = 0\n        WHERE op_id = ? AND (lease_token = ? OR 1) AND state"],
  ["a lost lease can still renew", L, "SET lease_until = ? WHERE op_id = ? AND lease_token = ?", "SET lease_until = ? WHERE op_id = ? AND (lease_token = ? OR 1)"],
  ["a late success is ignored", E, "if (timedOut && !r.isError)", "if (false)"],
  // Recovery rules
  ["the key isn't sent", E, 'if (rule.provider.kind === "key")', "if (false)"],
  ["the key changes on each send", E, "[rule.provider.name] = op.op_id", "[rule.provider.name] = op.op_id + Math.random()"],
  ["key retention is ignored", E, "this.clock.now() - op.first_dispatch_at! >= p.retentionMs", "false"],
  ["no attempt limit", E, "op.attempts >= MAX_ATTEMPTS", "op.attempts >= 8"],
  ["silent retry with no key and no lookup", E, 'if (p.kind === "none") return this.escalate(op, lease, "this provider offers no key and no way to look the record up");', 'if (p.kind === "none") return this.dispatch(op, lease, rule);'],
  ["absence is trusted at once", E, "started >= op.last_dispatch_at + p.boundMs)", "true)"],
  ["absence is trusted without a bound", E, 'p.boundMs !== undefined && seen.kind === "absent" && started >= op.last_dispatch_at + p.boundMs', 'seen.kind === "absent" && started >= op.last_dispatch_at + (p.boundMs ?? 0)'],
  ["a failed lookup counts as absence", E, 'seen.kind === "absent" && started', "started"],
  ["the wait budget is ignored", E, "this.clock.now() + this.contract.waitBudgetMs)", "Infinity)"],
  ["the first of several matches is taken", E, "if (hits.length > 1)", "if (false)"],
  ["lookup ignores the amount and order", E, "return Object.entries(p.match).every(", "return true || Object.entries(p.match).every("],
  ["lookup accepts older records", E, "if (p.createdAtField && Number", "if (false && Number"],
  ["lookup accepts a record already used", E, "if (claimed.has(String(at(rec, p.idField)))) return false;", ""],
  ["any error counts as not executed", E, 'rule.definiteErrors.includes(errorCode(got.r) ?? "")', "true"],
  ["a lost connection counts as not executed", E, "got.e instanceof NotSent", "true"],
  ["a refused retry erases the first attempt", E, "if (definite && firstTry)", "if (definite)"],
  ["cancel is ignored", E, "if (cancelled?.aborted) return", "if (false) return"],
  ["a cancel before sending is called unknown", E, "cancelled?.aborted && op.last_dispatch_at === null", "false"],
  ["a second copy doesn't wait", E, 'while (b.kind === "in_flight" && ', 'while (false && '],
  ["a second copy waits past the budget", E, "this.clock.now() < until) {", "true) {"],
  ["a cancelled copy keeps waiting", E, "&& !cancelled?.aborted && this", "&& this"],
  ["ignored wording isn't reported", E, 'return changed.length ? `', 'return false ? `'],
  ["unlisted tools are passed on", E, 'if (!rule) return say("refused"', 'if (!rule) return { status: "executed", result: await this.upstream.call(tool, args, {}) }; if (!rule) return say("refused"'],
  ["unknown outcomes look like success", E, 'isError: status !== "executed" && status !== "replayed"', "isError: false"],
  // Approval and people
  ["approval isn't needed", L, "opt.approvalAlways && !this.useApproval(call, null)", "false"],
  ["approval ignores the arguments", L, "tool=? AND args_hash=? AND status='granted'", "tool=? AND (args_hash=? OR 1) AND status='granted'"],
  ["approval ignores the tool", L, "actor=? AND tool=? AND args_hash=? AND status='granted'", "actor=? AND (tool=? OR 1) AND args_hash=? AND status='granted'"],
  ["approval ignores the caller", L, "tenant=? AND actor=? AND tool=? AND args_hash=? AND status='granted'", "tenant=? AND (actor=? OR 1) AND tool=? AND args_hash=? AND status='granted'"],
  ["approval ignores the tenant", L, "WHERE tenant=? AND actor=? AND tool=? AND args_hash=? AND status='granted'", "WHERE (tenant=? OR 1) AND actor=? AND tool=? AND args_hash=? AND status='granted'"],
  ["approval can be used again", L, "SET status='used', used_at", "SET status='granted', used_at"],
  ["granted approval never expires", L, "status='granted' AND expires_at > ? LIMIT", "status='granted' AND ? > 0 LIMIT"],
  ["an old request can be approved", L, "AND status = 'requested' AND expires_at > ?\").run(decision", "AND status = 'requested' AND ? > 0\").run(decision"],
  ["an unapproved request counts", L, "args_hash=? AND status='granted'", "args_hash=? AND status IN ('granted','requested')"],
  ["any tenant can decide", L, "WHERE nonce = ? AND tenant = ? AND status", "WHERE nonce = ? AND (tenant = ? OR 1) AND status"],
  ["any tenant can resolve", L, "WHERE op_id = ? AND tenant = ? AND state = 'outcome_unknown'", "WHERE op_id = ? AND (tenant = ? OR 1) AND state = 'outcome_unknown'"],
  ["settled operations can be rewritten", L, "AND tenant = ? AND state = 'outcome_unknown'", "AND tenant = ?"],
  ["resolving needs no evidence", L, "if (!by.trim() || !evidence.trim())", "if (!by.trim())"],
  ["a person's no is ignored", E, 'if (a !== "granted") return this.approvalReply(a);', ""],
  // Proxy and operator command
  ["elicitation: any answer is yes", P, 'r.action === "accept" && r.content?.["approve"] === true', 'r.action === "accept"'],
  ["the proxy shows unlisted tools", P, "tools.filter((t) => o.contract.tools[t.name])", 'tools.concat({ name: "extra", inputSchema: { type: "object" } })'],
  ["ops: approve needs no name", O, 'if (!v.by) { out(HELP); return 2; }', "v.by ??= 'someone';"],
];

const root = mkdtempSync(join(tmpdir(), "chronicle-mutate-"));
// Quick files first. The next group runs only if the first one noticed nothing.
const core = ["identity", "engine", "approval"].map((t) => `test/${t}.test.ts`), sim = ["test/bench.test.ts"], stdio = ["test/proxy.test.ts"];

function runTests(dir: string, files: string[]): Promise<boolean> {
  return new Promise((done) => {
    // A mutant that hangs has been noticed too, so a timeout counts as a failure of the tests.
    const p = spawn(process.execPath, ["--test", "--test-isolation=none", ...files], { cwd: dir, stdio: "ignore" });
    const t = setTimeout(() => p.kill(), 90_000);
    p.on("exit", (code) => { clearTimeout(t); done(code === 0); });
  });
}
function copy(id: string): string {
  const dir = join(root, id);
  for (const d of ["src", "bench", "test", "docs", "README.md", "census/data/summary.json", "census/data/agreement.json"]) cpSync(d, join(dir, d), { recursive: true });
  cpSync("package.json", join(dir, "package.json"));
  symlinkSync(join(process.cwd(), "node_modules"), join(dir, "node_modules"), "junction");
  return dir;
}

const survived: string[] = [];
try {
  const control = copy("control");
  const ok = await Promise.all([core, sim, stdio].map((f) => runTests(control, f)));
  if (ok.includes(false)) throw new Error("the unbroken copy fails its own tests, so nothing can be concluded");
  const queue = mutants.map((m, i) => [i, m] as const);
  const lanes = Math.max(2, Math.min(8, cpus().length >> 1));
  await Promise.all(Array.from({ length: lanes }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [i, [name, file, from, to]] = job, dir = copy(String(i)), path = join(dir, file), before = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
      if (before.split(from).length !== 2) throw new Error(`"${name}": the text to break must occur exactly once in ${file}, found ${before.split(from).length - 1}`);
      writeFileSync(path, before.replace(from, () => to));
      if (file === P || file === O ? await runTests(dir, stdio) : (await runTests(dir, core)) && (await runTests(dir, sim))) survived.push(name);
    }
  }));
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
console.log(`${mutants.length - survived.length} of ${mutants.length} sabotaged versions were caught`);
for (const s of survived) console.log(`  NOT caught: ${s}`);
process.exitCode = survived.length ? 1 : 0;
