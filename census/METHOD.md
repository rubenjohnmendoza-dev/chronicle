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

## Changes after the method was committed

1. **PostHog's annotations** come from JSON files next to its code. The extractor reads only code, so those files were added at the same commit. Otherwise its tools would have been counted as having no annotations.
2. **More registration patterns** (nested `config` objects, factory functions, `*_tool` decorators) were added after looking at the 40 repositories where nothing was found. 36 still have no extracted tools. Many of those are thin clients for a remote server.
3. **Only 40 of PostHog's 396 idempotency claims were read,** drawn at random. The method said all. They are generated from one template. Every other claim was read.
4. **Every write tool that claims to be read-only was read,** which the method didn't ask for. All were mistakes in the write rule and were relabelled. Similar mistakes in tools *without* that annotation were not corrected. The rule check suggests about 6% of flagged writes.
5. **Compensation is not an upper bound,** as the method said. The check found that the rule misses some (7 of 11 found).
6. **Extraction coverage** was compared with simple text counts in 12 random repositories. No clear gap was seen. This was a rough look, not a measured recall.
7. **Parameters that couldn't be read** (82 of 680 random, 590 of 1,158 top) are counted as "no key", unless a search of the tool's source and its schemas found a key-like name. Every such name was read.

One more parameter, Google Drive's `pregeneratedId`, can make a retry safe but isn't documented that way in the tool, so it isn't counted.

8. **A second labeller was added.** DeepSeek labelled 166 tools: all 50 from the lookup and undo check, every keyed tool, 28 idempotency claims, 7 removals, 25 corrected reads and 30 from the write check. The sample, prompt and first labels were fixed before the run. Its list of a server's other tools was limited to 30,000 characters, which cut off PostHog's.
9. **54 corrections** followed. 11 came straight from the second labeller, 41 from looking for the same mistakes elsewhere, and 2 from reading a disputed claim again. They include 16 tools that always refuse, and 18 `manage` tools that the rule had called reads. The lists of verbs were not changed, so a new run needs the same corrections.
10. **Key-like names on tools labelled as reads** were also read. The method had only covered writes. That found 4 more keyed tools.

## Files

| File | Content |
|---|---|
| `data/frame.csv` | Every GitHub repository in the registry that could be resolved, with stars, language and commit |
| `data/sample.csv` | The 150 sampled repositories |
| `data/tools.csv` | One row per extracted tool. `write_rule` is the rule's label and `write` is the final one |
| `data/no-tools.csv` | Sampled repositories with no extracted tools |
| `data/review.csv` | Labels set by reading, with the reason and the source line |
| `data/validation.csv` | Tools labelled by reading before the rule's label was shown |
| `data/second-sample.csv`, `data/second-labels.csv` | What the second labeller was asked, and what it answered |
| `data/first-labels.csv` | The first reader's labels for those tools, before any correction |
| `data/agreement.json`, `data/disagreements.csv` | The comparison, and a verdict for each disagreement |
| `data/corrections.csv` | Labels changed afterwards, with the reason. These win over `review.csv` |
| `data/controlled.csv` | Reference server tools called twice |
| `data/summary.json` | The totals and intervals |
