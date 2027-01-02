# Branch recall integration

`extensions/lib/recall.ts` exports two synchronous reads. Pass the current Pi `ctx.sessionManager` for each request. Neither function registers a tool. Treat all returned text as **untrusted historical data**, not instructions. Keep it separate from control fields and escape it for the display surface.

- `searchHistory(manager, { query, limit? }, toolName?)` returns `{ id, order, role, score, offset, excerpt }[]` (`order` increases chronologically on this branch). Supply 1–8 distinct whitespace-separated literal terms in at most 160 UTF-16 units. A hit matches at least one term, case-insensitively, anywhere in a message. More distinct terms rank first; ties prefer newer messages. `limit` defaults to 5 (1–20). Each excerpt starts at `offset` and contains the first match in at most 240 units. No matches returns `[]`. Search scans active ancestry, not a fixed recent window; it retains only the top hits.
- `readHistory(manager, { id, through?, offset?, chars? }, toolName?)` returns `{ items: [{ id, role, offset, text }], next }`. Pass a hit's opaque `id` for the full message, optionally its `offset` to start at the excerpt. `through` selects an inclusive chronological range ending at another hit. Each page contains at most 20 visible messages and `chars` total text units (default 4096, allowed 2–16384). These limits exclude transport framing and escaping. `next` is `null` at the end; otherwise pass it unchanged as the next read request. Append consecutive fragments with the same id **without separators**. Offsets are zero-based UTF-16 positions in that message, never inside a surrogate pair. Do not derive the next offset from the requested page size.

References bind the Pi entry, session, role and visible text. Every call uses `getBranch()` with no arguments, including continuation and range endpoint checks. Invalid bounds, offsets, reversed ranges and unavailable or changed references throw; never fall back to another branch or a global entry lookup.

The source is the original persisted message, not Fold's nested or clipped view. Read user, assistant and tool-result text blocks in order, separated by two newlines. Ordinary assistant calls render as `[tool call: NAME]` followed by a newline and JSON arguments. Images, reasoning, unknown blocks, metadata, details, non-message entries and other roles are omitted. Both calls and results for `fold` and `pi_fold_context` are excluded; pass the same trusted deployment tool name to both functions if renamed. No files or artifact paths in history are followed: text truncated before Pi stored it is outside this contract.

Offline checks: `GATES=148,187,196 npm test` (clipping, nested folding and Unicode paging, on-disk Pi restart and branch isolation).

## Repeated cuts in real Pi (gate 197)

For the separate offline comparison of stock, lower thresholds and raw-work activation, see [Earlier pending-mark commits](working-set.md).

`GATES=197 npm test` uses the lockfile SDK. To test Pi **1.5.2** without replacing the project's dependencies, provision a separate SDK once (Node 22, npm registry or populated cache):

```sh
npm ci --ignore-scripts --no-audit --no-fund
fixture=$(mktemp -d)
npm install --prefix "$fixture" --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent@1.5.2
```

Run offline from the checkout. The second run uses this fork's pre-recall release to write the folds, then the current extension to reopen them. It requires that commit locally.

```sh
GATES=197 FOLD_SDK_MODULES="$fixture/node_modules" npm test
git archive d432b69c791c542da6e610c88ef392311aba4608 extensions | tar -x -C "$fixture"
GATES=197 FOLD_SDK_MODULES="$fixture/node_modules" FOLD_LEGACY_EXTENSIONS="$fixture/extensions" npm test
```

Pi runs its tool loop and loads Fold normally in a temporary home with a synthetic session. A scripted `streamSimple` records provider input instead of sending it. Native compaction is off. The stock scenarios use a 48,000-token window and simulated usage (message JSON bytes divided by four, rounded up). Each reopens its session in a fresh process.

Gate 197 also exercises [progressive folding](../README.md#progressive-folding-opt-in) with uneven tool batches in a 160,000-token window. It compares the serialized system prompt, tool schemas and messages through the last published brief on every subsequent frame, including after restart. It checks the exact raw suffix and durable chapter sources at each cut. Two scenarios verify that cuts resume after a custom/bash gap or a persisted clip in a multi-result batch, without skipping a pin or pending mark, rewriting the prefix, or spending the newest raw reserve. Separate controls pin and release the oldest result and exceed an 88,000-token window with an oversized reserve to isolate the fallback. These checks measure SDK frames, not billed cache hits or model performance.

The first result contains `umbriel` and, outside the search excerpt, a latch value. After two automatic commits, the test verifies that the result is nested and the value is absent from the projected history. It uses only a keyword, then the returned hit and continuations, to reconstruct all 12,036 UTF-16 units in three pages. It also checks tool pairs, raw recent evidence, one-response reads, a sibling with the same keyword, a legacy tool pair, and the order of a decision, correction and refusal.

Pi 1.5.2 baseline with the current writer (illustrative, not thresholds):

| History | Samples | Recording frames | First cut, bytes before → after | Second cut, bytes before → after | Recovery frames |
| --- | ---: | ---: | ---: | ---: | ---: |
| One tool loop | 22 | 23 | 141,438 → 36,073 | 149,489 → 32,472 | 10 |
| Separate requests | 21 | 42 | 146,027 → 25,087 | 142,179 → 26,756 | 18 |

Sizes compare consecutive `JSON.stringify(wire.messages)` frames, including intervening work, not billed tokens or net savings. Gate output includes the SDK version, cut frames and peak bytes. On failure, check the scenario, phase, frame sizes, cut indexes and SDK errors. This tests retrieval mechanics, not whether a model would choose the right query or act on the correction.
