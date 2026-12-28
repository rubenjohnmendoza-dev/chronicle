import { readFileSync } from "node:fs";
import { z } from "zod";
import { normalize, sha256 } from "./canonical.ts";

const field = z.strictObject({
  arg: z.string().min(1),
  normalize: z.enum(["exact", "trim", "id_ignore_case", "money", "integer", "upper"]),
  default: z.union([z.string(), z.number()]).optional(),
});

const provider = z.discriminatedUnion("kind", [
  /** The provider promises that a repeated key is applied once, for at least retentionMs. */
  z.strictObject({ kind: z.literal("key"), in: z.enum(["argument", "meta"]), name: z.string().min(1), retentionMs: z.number().positive() }),
  /** The provider can show the record. boundMs: longest time until a sent request has either taken effect and become
   *  visible, or never will. Leave it out if nobody can promise one: absence then never permits a retry. */
  z.strictObject({
    kind: z.literal("lookup"),
    tool: z.string().min(1),
    args: z.record(z.string(), z.string()),
    recordsAt: z.string().min(1),
    match: z.record(z.string(), z.strictObject({ field: z.string(), normalize: field.shape.normalize })),
    idField: z.string().min(1),
    createdAtField: z.string().optional(),
    boundMs: z.number().nonnegative().optional(),
  }),
  z.strictObject({ kind: z.literal("none") }),
]);

const write = z.strictObject({
  effect: z.literal("write"),
  family: z.string().min(1),
  identity: z.record(z.string(), field).refine((f) => Object.keys(f).length > 0, "needs at least one field"),
  windowMs: z.number().positive(),
  provider,
  /** Values of `code` in an error result that prove nothing was changed. Any other error counts as unknown. */
  definiteErrors: z.array(z.string()).default([]),
  approval: z.enum(["never", "always"]).default("never"),
});

export const contractSchema = z
  .strictObject({
    tenant: z.string().min(1),
    actor: z.string().min(1),
    upstream: z.strictObject({ command: z.string(), args: z.array(z.string()).default([]) }).optional(),
    timeoutMs: z.number().positive().default(30_000),
    /** Added to timeoutMs: how long a silent worker keeps an operation before another may recover it. */
    leaseSlackMs: z.number().positive().default(10_000),
    waitBudgetMs: z.number().nonnegative().default(60_000),
    tools: z.record(z.string(), z.union([z.strictObject({ effect: z.literal("read") }), write])),
  })
  .superRefine((c, ctx) => {
    const families = new Map<string, string>();
    for (const [name, t] of Object.entries(c.tools)) {
      if (t.effect === "read") continue;
      // Tools in one family must agree, or the same intent would get two identities.
      const shape = JSON.stringify([
        Object.entries(t.identity).map(([k, f]) => [k, f.normalize, f.default ?? null]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
        t.windowMs,
      ]);
      const seen = families.get(t.family);
      if (seen !== undefined && seen !== shape) ctx.addIssue({ code: "custom", message: `${name}: tools in family "${t.family}" must use the same identity fields and window` });
      families.set(t.family, shape);
      if (t.provider.kind === "lookup") {
        if (c.tools[t.provider.tool]?.effect !== "read") ctx.addIssue({ code: "custom", message: `${name}: lookup tool "${t.provider.tool}" must be listed as a read tool` });
        for (const k of [...Object.keys(t.provider.match), ...Object.values(t.provider.args)]) if (!t.identity[k]) ctx.addIssue({ code: "custom", message: `${name}: lookup uses unknown identity field "${k}"` });
      }
    }
  });

export type Contract = z.infer<typeof contractSchema>;
export type WriteTool = z.infer<typeof write>;
export type Args = Record<string, unknown>;

export const loadContract = (path: string): Contract => contractSchema.parse(JSON.parse(readFileSync(path, "utf8")));

export interface Intent {
  /** Same business intention, same key. Doesn't include the call ID, the tool name or free text. */
  key: string;
  family: string;
  fields: Record<string, string>;
}

export class IntentError extends Error {}

export function deriveIntent(who: { tenant: string; actor: string }, tool: WriteTool, args: Args): Intent {
  const fields: Record<string, string> = {};
  for (const [name, f] of Object.entries(tool.identity)) {
    const raw = args[f.arg] ?? f.default;
    if (raw === undefined) throw new IntentError(`"${f.arg}" is missing, so this request can't be told apart from others`);
    try {
      fields[name] = normalize(f.normalize, raw);
    } catch (e) {
      throw new IntentError(`"${f.arg}" ${(e as Error).message}`);
    }
  }
  return { key: sha256({ v: 1, tenant: who.tenant, actor: who.actor, family: tool.family, fields }), family: tool.family, fields };
}
