/** Stdio MCP proxy: agent <-> Chronicle <-> one upstream MCP server. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, CallToolResultSchema, ErrorCode, ListToolsRequestSchema, McpError, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { loadContract, type Args, type Contract } from "./contract.ts";
import { Engine, NotSent, type Approver, type Upstream } from "./engine.ts";
import { Ledger } from "./ledger.ts";

const own: Tool[] = [
  {
    name: "chronicle_status",
    description: "Show what is known about an operation that Chronicle recorded. Read only.",
    inputSchema: { type: "object", properties: { operation_id: { type: "string" } }, required: ["operation_id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "chronicle_request_repeat",
    description: "Use only after another tool answered that a request was already done, and only if a second, separate effect is really needed. Asks a person to approve it. Sends nothing by itself. To carry out a request for the first time, call the normal tool: a repeat is recognised and is not sent twice.",
    inputSchema: { type: "object", properties: { tool: { type: "string" }, arguments: { type: "object" }, reason: { type: "string" } }, required: ["tool", "arguments", "reason"] },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

export async function connectProxy(o: { contract: Contract; ledger: Ledger; agentSide: Transport; upstreamSide: Transport }): Promise<{ server: Server; client: Client }> {
  const client = new Client({ name: "chronicle", version: "0.1.0" });
  await client.connect(o.upstreamSide);
  // The SDK's own timeout is set longer than ours, so the ledger always decides first.
  const options = { timeout: o.contract.timeoutMs * 2 };
  const upstream: Upstream = {
    async call(name, args, meta) {
      try {
        return (await client.callTool({ name, arguments: args, ...(Object.keys(meta).length ? { _meta: meta } : {}) }, CallToolResultSchema, options)) as CallToolResult;
      } catch (e) {
        if (e instanceof McpError && (e.code === ErrorCode.MethodNotFound || e.code === ErrorCode.InvalidParams)) throw new NotSent(e.message);
        throw e;
      }
    },
  };
  const server = new Server({ name: "chronicle", version: "0.1.0" }, { capabilities: { tools: {} } });

  const approver: Approver = async (a) => {
    if (!server.getClientCapabilities()?.elicitation) return "unavailable";
    try {
      const r = await server.elicitInput({
        message: `Approve one use of "${a.tool}"?\nArguments: ${a.args_json}\nReason: ${a.reason}\nRequest: ${a.nonce}`,
        requestedSchema: { type: "object", properties: { approve: { type: "boolean", title: "Approve this exact call once" } }, required: ["approve"] },
      });
      return r.action === "accept" && r.content?.["approve"] === true ? "granted" : r.action === "cancel" ? "unavailable" : "denied";
    } catch {
      return "unavailable";
    }
  };
  const engine = new Engine({ contract: o.contract, ledger: o.ledger, upstream, approver });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {});
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    // Tools outside the contract are hidden here and refused by the engine.
    return { tools: [...tools.filter((t) => o.contract.tools[t.name]), ...own] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const args = (req.params.arguments ?? {}) as Args;
    const callId = `${String(extra.requestId)}:${randomUUID()}`;
    if (req.params.name === "chronicle_status") {
      const op = o.ledger.get(String(args["operation_id"]));
      const mine = op && op.tenant === o.contract.tenant && op.actor === o.contract.actor;
      return { content: [{ type: "text", text: mine ? JSON.stringify({ operation: op.op_id, state: op.state, tool: op.tool, attempts: op.attempts }) : "No such operation." }], isError: !mine };
    }
    if (req.params.name === "chronicle_request_repeat") {
      return (await engine.requestRepeat(String(args["tool"]), (args["arguments"] ?? {}) as Args, String(args["reason"]), callId)).result;
    }
    // After a cancel, nothing new is sent, but the first request is still watched: the provider may already have acted.
    return (await engine.call(req.params.name, args, callId, extra.signal)).result;
  });
  await server.connect(o.agentSide);
  return { server, client };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { contract: { type: "string" }, ledger: { type: "string" } } });
  if (!values.contract || !values.ledger) throw new Error("Usage: node src/proxy.ts --contract <file.json> --ledger <file.db>");
  const contract = loadContract(values.contract);
  if (!contract.upstream) throw new Error("The contract needs an upstream command");
  const upstreamSide = new StdioClientTransport({ ...contract.upstream, env: getDefaultEnvironment(), stderr: "inherit" });
  await connectProxy({ contract, ledger: new Ledger(values.ledger), agentSide: new StdioServerTransport(), upstreamSide });
}
