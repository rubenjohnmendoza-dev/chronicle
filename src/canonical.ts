import { createHash } from "node:crypto";

/** JSON with sorted object keys, so that the same data always gives the same text. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Numbers must be finite");
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

export const sha256 = (value: unknown): string => createHash("sha256").update(canonical(value)).digest("hex");

export type Normalizer = "exact" | "trim" | "id_ignore_case" | "money" | "integer" | "upper";

/** Turn one argument into its identity form. Throws when the value is ambiguous: guessing could merge or split intents. */
export function normalize(kind: Normalizer, value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") throw new Error("must be text or a number");
  const text = String(value).normalize("NFKC").trim();
  switch (kind) {
    case "exact":
      return `${typeof value}:${value}`;
    case "trim":
      if (!text) throw new Error("must not be empty");
      return text;
    case "id_ignore_case":
    case "upper":
      if (!text) throw new Error("must not be empty");
      return text.toUpperCase();
    case "integer":
      if (!/^-?\d+$/.test(text)) throw new Error("must be a whole number");
      return BigInt(text).toString();
    case "money": {
      const plain = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replaceAll(",", "") : text;
      const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(plain);
      if (!m) throw new Error("must be a plain amount such as 120.50");
      const fraction = (m[3] ?? "").replace(/0+$/, "");
      if (fraction.length > 2) throw new Error("must not have more than two decimal places");
      const minor = BigInt(m[2]! + fraction.padEnd(2, "0"));
      return `${m[1] && minor ? "-" : ""}${minor}`;
    }
  }
}
