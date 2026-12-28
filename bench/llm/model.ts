import { execFileSync } from "node:child_process";

export interface Msg { role: "system" | "user" | "assistant" | "tool"; content: string | null; tool_call_id?: string; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
export interface ToolDef { name: string; description?: string | undefined; inputSchema: unknown }
export interface Reply { message: Msg; tokensIn: number; tokensOut: number; tokensCached: number; costUsd: number; ms: number; model: string }
export type Chat = (messages: Msg[], tools: ToolDef[]) => Promise<Reply>;

const MAX_OUT = 600;

/** US dollars per million tokens for deepseek-flash, read on 26 December 2026. Peak: 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday. */
export function price(now: Date) {
  const day = now.getUTCDay(), h = now.getUTCHours(), peak = day >= 1 && day <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
  return peak ? { in: 0.3, out: 1.2, cached: 0.006 } : { in: 0.15, out: 0.6, cached: 0.003 };
}

/** From the environment, or from the Windows user settings when this shell started before the key was set. Never printed. */
export function apiKey(): string {
  let k = process.env["DEEPSEEK_API_KEY"];
  if (!k && process.platform === "win32") {
    try { k = /REG_\w+\s+(\S+)/.exec(execFileSync("reg", ["query", "HKCU\\Environment", "/v", "DEEPSEEK_API_KEY"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))?.[1]; } catch { /* reported below */ }
  }
  if (!k) throw new Error("DEEPSEEK_API_KEY is not set");
  return k;
}

/** A hard limit: the most a request could cost is set aside first, and a request that could pass the limit isn't sent. */
export function deepseek(limitUsd: number, spent = { usd: 0 }): Chat {
  const key = apiKey();
  return async (messages, tools) => {
    const body = JSON.stringify({
      model: "deepseek-flash", temperature: 0, max_tokens: MAX_OUT, thinking: { type: "disabled" }, messages,
      tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description ?? "", parameters: t.inputSchema } })),
    });
    for (let attempt = 0; ; attempt++) {
      const p = price(new Date()), worst = ((Buffer.byteLength(body) + 1000) * p.in + MAX_OUT * p.out) / 1e6;
      if (spent.usd + worst > limitUsd) throw new Error("The budget would be passed, so nothing more was sent");
      spent.usd += worst;
      const t = performance.now();
      try {
        const r = await fetch("https://api.deepseek.com/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(60_000) });
        if (!r.ok) throw new Error(`the model API answered ${r.status}`);
        const d = (await r.json()) as any, u = d.usage, cached = u.prompt_tokens_details?.cached_tokens ?? 0;
        const costUsd = ((u.prompt_tokens - cached) * p.in + cached * p.cached + u.completion_tokens * p.out) / 1e6;
        spent.usd += costUsd - worst;
        return { message: d.choices[0].message as Msg, tokensIn: u.prompt_tokens, tokensOut: u.completion_tokens, tokensCached: cached, costUsd, ms: performance.now() - t, model: d.model as string };
      } catch (e) {
        if (attempt === 2) throw new Error(`model call failed: ${(e as Error).message}`);
        await new Promise((ok) => setTimeout(ok, 1_000 * 2 ** attempt));
      }
    }
  };
}
