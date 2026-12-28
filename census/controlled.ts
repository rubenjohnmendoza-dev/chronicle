/** Send each write to the official reference servers twice, and compare the stored state with what the annotation claims. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REF = "census/cache/ref/node_modules/@modelcontextprotocol";
const tree = (d: string): Record<string, string> => Object.fromEntries(readdirSync(d, { recursive: true }).map(String).sort().map((f) => [f, statSync(join(d, f)).isDirectory() ? "<dir>" : readFileSync(join(d, f), "utf8")]));
const rows: string[][] = [];

async function check(server: string, setup: (d: string) => void, start: (d: string) => { args: string[]; env?: Record<string, string> }, prepare: [string, object][], tool: string, args: (d: string) => object) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "census-")));
  setup(dir);
  const s = start(dir), c = new Client({ name: "census", version: "1" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: s.args, env: { ...s.env }, stderr: "ignore" }));
  try {
    const def = (await c.listTools()).tools.find((t) => t.name === tool);
    if (!def) { rows.push([server, c.getServerVersion()!.version, tool, "", "tool not in this version", "", "", ""]); return; }
    for (const [name, a] of prepare) await c.callTool({ name, arguments: a as Record<string, unknown> });
    const s0 = JSON.stringify(tree(dir)), r1 = await c.callTool({ name: tool, arguments: args(dir) as Record<string, unknown> });
    const s1 = JSON.stringify(tree(dir)), r2 = await c.callTool({ name: tool, arguments: args(dir) as Record<string, unknown> }), s2 = JSON.stringify(tree(dir));
    const claim = String(def.annotations?.idempotentHint ?? "omitted"), extra = s1 !== s2;
    const verdict = r1.isError || s0 === s1 ? "test invalid: the first call changed nothing" : claim === "true" ? (extra ? "contradicted" : "holds") : extra ? "correctly not claimed" : "safe here, but not claimed";
    rows.push([server, c.getServerVersion()!.version, tool, claim, extra ? "yes" : "no", r1.isError ? "error" : "ok", r2.isError ? "error" : "ok", verdict]);
  } finally {
    await c.close();
    await new Promise((r) => setTimeout(r, 200));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const mem = (d: string) => ({ args: [`${REF}/server-memory/dist/index.js`], env: { MEMORY_FILE_PATH: join(d, "memory.jsonl") } });
const e = { name: "Order 1", entityType: "order", observations: ["damaged"] }, rel = { from: "Order 1", to: "Order 2", relationType: "replaces" };
const seed: [string, object][] = [["create_entities", { entities: [e, { ...e, name: "Order 2" }] }], ["create_relations", { relations: [rel] }]];
const memory = (tool: string, prep: [string, object][], args: object) => check("memory", () => {}, mem, prep, tool, () => args);
const fs = (tool: string, args: (d: string) => object) => check("filesystem", (d) => { writeFileSync(join(d, "a.txt"), "one two"); mkdirSync(join(d, "sub")); }, (d) => ({ args: [`${REF}/server-filesystem/dist/index.js`, d] }), [], tool, args);

await Promise.all([
  memory("create_entities", [], { entities: [e] }),
  memory("create_relations", [seed[0]!], { relations: [rel] }),
  memory("add_observations", [seed[0]!], { observations: [{ entityName: "Order 1", contents: ["refunded"] }] }),
  memory("delete_entities", seed, { entityNames: ["Order 1"] }),
  memory("delete_observations", seed, { deletions: [{ entityName: "Order 1", observations: ["damaged"] }] }),
  memory("delete_relations", seed, { relations: [rel] }),
  fs("write_file", (d) => ({ path: join(d, "b.txt"), content: "new" })),
  fs("create_directory", (d) => ({ path: join(d, "new") })),
  fs("edit_file", (d) => ({ path: join(d, "a.txt"), edits: [{ oldText: "one", newText: "one one" }] })),
  fs("move_file", (d) => ({ source: join(d, "a.txt"), destination: join(d, "sub", "a.txt") })),
  fs("copy_file", (d) => ({ source: join(d, "a.txt"), destination: join(d, "copy.txt") })),
]);
rows.sort((a, b) => a.join().localeCompare(b.join()));
const head = ["server", "version", "tool", "claims_idempotent", "second_call_changed_state", "first_result", "second_result", "verdict"];
writeFileSync("census/data/controlled.csv", [head, ...rows].map((r) => r.join(",")).join("\n") + "\n");
console.table(rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]]))));
