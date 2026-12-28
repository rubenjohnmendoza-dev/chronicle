# Threat model

## What is protected

One business intention should cause at most one effect at the provider, or a person should be told that nobody knows.

## Who is trusted

| Part | Trusted? |
|---|---|
| Agent and model | No. It may repeat, reword, or follow planted instructions |
| Contract file, ledger file and operator command | Yes. Anyone who can write to them can bypass everything |
| MCP client | Partly. It relays the person's answer when elicitation is used |
| MCP server and provider | For keeping the promises in the contract. Its annotations aren't trusted |

## Threats

| Threat | What Chronicle does | What is left |
|---|---|---|
| **Semantic duplicate:** the same intention in other words or through a sibling tool | Identity comes from declared, normalised fields and a tool family | Splitting an amount, or naming the resource by another ID, looks like a new intention |
| **Re-plan duplicate:** new call ID after a lost answer or crash | Call IDs are logged but never used as identity | An agent with another actor name has separate intents |
| **Two copies at once** | One database transaction decides. The second copy waits for the first, and gets its outcome | A copy made between Chronicle and the provider. Only a provider key stops that |
| **Two workers** | A lease with a one-time token. A worker that lost its lease can't start a send or record an outcome | A request that already left can't be recalled |
| **Stale read:** the lookup doesn't show the record yet | "Not found" permits a resend only after the provider's stated limit | If the provider is slower than its limit, a duplicate happens. This was 25% of `stale_read` trials |
| **Wrong record matched** | Records already tied to another operation are skipped, and so are records older than the send if the contract names a time field. Two matches need a person | A person who makes the same refund by hand at the same time may be taken for ours. Clock differences can hide a record |
| **Unknown outcome** | Stays unknown until it is settled. It doesn't expire, and an approval can't override it | A person can record the wrong answer |
| **Provider without key or lookup** | Never retried after an unknown outcome | Work can wait on a person |
| **Unclear errors** | Every error counts as unknown unless the contract lists its code as definite | A wrong entry in that list allows a duplicate. "Invalid parameters" and "method not found" protocol errors are trusted to mean that nothing ran |
| **Forgotten key** | No resend after the retention time in the contract | A provider that forgets sooner |
| **Cross-tenant access** | Tenant and actor come from the contract, not from the agent. They are part of the identity and of every approval | One ledger file holds all tenants. Use one file per tenant if operators must be kept apart |
| **Approval replay** | Bound to the tool, the exact arguments, the caller and one random request ID. Used once, and expires 15 minutes after the agent asked | See below |
| **Tool not in the contract** | Hidden from the list and refused | None known |
| **Planted text asking for a repeat** | A repeat needs a person. The agent's reason is shown as the agent's words | A persuasive reason can mislead the person |

## Approval has a weak side

With elicitation, the question goes through the agent's own client. A client that answers "yes" by itself approves on nobody's behalf. If that matters, turn elicitation off in the client and use the operator command on a machine that the agent can't reach.

[Gatekeeper MCP](https://github.com/rubenjohnmendoza-dev/gatekeeper-mcp) goes further: its one-time token is only shown on a separate signed-in page. Chronicle doesn't have that. The name given with `--by` is recorded, not verified.

## Stored data

The ledger keeps full arguments and results in plain text, because it must be able to resend and replay them. Treat the file like the provider's own records. There is no automatic clean-up, and the history isn't protected against someone who edits the file.
