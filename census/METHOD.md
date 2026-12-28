# Census method

Written and committed before any repository was sampled or read. Later changes are listed at the end, with the reason.

## Question

When an MCP write tool is called and the outcome is lost, what does the server give the caller to recover safely?
For each write tool we record whether it accepts an idempotency key, whether the same server exposes a way to look up
the outcome, whether it exposes an undo, and what its annotations claim.

## Frame and sample

1. **Frame:** every server marked latest in the official MCP registry (`registry.modelcontextprotocol.io`) on the run date.
   Servers are reduced to distinct GitHub repositories.
2. **Eligible:** public, not archived, not a fork, not empty, and mainly Python, TypeScript or JavaScript.
3. **Two strata:**
   - `top`: the 30 eligible repositories with the most stars.
   - `random`: 120 drawn from all the others with seed `20261228`.
4. Each repository is pinned to the commit that was the head of its default branch when sampled.
5. A repository is never replaced because of what it contains. If no tools can be extracted, it stays in the sample and is
   reported as such.

The strata are reported separately. `top` describes popular repositories. Only `random` is used to describe the registry.

## Extraction

Source archives are read as text. **Nothing from a sampled repository is installed, imported or executed.**
Tests, examples, vendored code and build output are skipped, and so are files over 400 KB. Tree-sitter finds:

- Python: functions decorated with `@<x>.tool`, and `Tool(name=..., inputSchema=...)`
- TypeScript and JavaScript: `.tool(...)`, `.registerTool(...)`, `.addTool(...)`, and object literals with a `name` and
  an input schema

For each tool: name, description, parameter names, annotations, and the source span.

## Definitions

| Field | Rule |
|---|---|
| `write` | Calling the tool is meant to change state outside the call: create, update, delete, send, pay, run, deploy. Reading, searching, formatting and calculating are not writes. |
| `accepts_key` | A parameter whose documented purpose is to identify the logical request so that a repeat is not applied twice (`idempotency_key`, `client_request_id`, `dedupe_key`). An ordinary record ID doesn't count. |
| `has_lookup` | The same server has a read tool for the same kind of record that the write changes, so a caller could check. This is an **upper bound**: it doesn't prove that the lookup is fresh or that one record can be tied to one attempt. |
| `has_compensation` | The same server has a tool that undoes the write for the same kind of record (create/delete, add/remove, archive/unarchive), or refund/cancel. Also an upper bound. |
| `annotations` | `readOnlyHint`, `destructiveHint`, `idempotentHint` as literally written. Omitted is recorded as omitted, not as the default in the specification. |

## Checking the rules

- The rules label every tool. A random sample of tools (seed `20261229`) is then labelled by reading the source, without
  the rule's label in view, and precision and recall are reported.
- **Every** write tool that claims `idempotentHint: true` and every one with a key parameter is read.
- An `idempotentHint: true` claim is **supported** if the code sends an absolute set, a delete by ID, or an upsert or key;
  **contradicted** if a second identical call makes another record, message, charge or run; **unclear** if the source
  doesn't settle it.
- The reader is an AI model (Claude), not a person. That is a limitation, and it is stated wherever the labels are used.

## Controlled runs

Duplicate requests are run only against the official reference servers from `modelcontextprotocol/servers`, whose source is
read first. They use a temporary folder and invented data. Sampled third-party servers are not run.

## Intervals

Repository shares use Wilson 95% intervals. Tool shares are clustered inside repositories, so they use a bootstrap that
resamples repositories.
