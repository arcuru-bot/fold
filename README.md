# pi-fold

[![npm](https://img.shields.io/npm/v/pi-fold)](https://www.npmjs.com/package/pi-fold) [![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22142456.svg)](https://doi.org/10.5281/zenodo.22142456)

**Lossless context folding for Pi.** pi-fold rotates stale context out of the window and into short briefs, while the exact originals stay on disk one tool call away. It runs automatically and batches its rewrites so the prefix cache stays warm.

![pi-fold folding a session in place: marks outline completed spans as the session works, and the marks commit together at a fold event](https://raw.githubusercontent.com/shaneconner/fold/main/media/fold-demo.gif)

## Install

```sh
pi install npm:pi-fold
```

Requires Node 22+ and Pi 0.83+ (Pi 1.0 needs Node 22.19+). Licensed [MITNC-1.0](https://github.com/shaneconner/fold/blob/main/LICENSE): MIT terms for everyone except Anthropic, in support of open AI research and the community that does it.

It is meant to be paired with a long-term memory store such as [pi-canon](https://github.com/shaneconner/canon). Folding keeps the window lean; the store keeps what the session learned. That pairing is what the results below measure.

## How it differs from compaction

Compaction replaces the transcript with a summary and discards the originals. It is simple, it works well, and it is a sound default for most sessions. Folding is an alternative shape: it replaces old spans with briefs and keeps the originals retrievable.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/shaneconner/fold/main/media/fold-vs-compaction-dark.svg">
  <img alt="Compaction turns the transcript into a summary and discards the originals, so the session starts over. pi-fold turns it into a brief and keeps the exact originals on disk, one peek away, so the session keeps going." src="https://raw.githubusercontent.com/shaneconner/fold/main/media/fold-vs-compaction-light.svg">
</picture>

On a 64-stage coding assignment over the curl codebase, followed by a 16-question recall test about the whole session:

| Setup | Recall | Cost | Wall clock |
| --- | ---: | ---: | ---: |
| Compaction | 4 / 16 | $151 | 6.9h |
| Compaction + memory store | 14 / 16 | $202 | 9.0h |
| **pi-fold + memory store** | **14 / 16** | **$101** | **5.2h** |

In this test the pairing matched the recall of compaction with a memory store at about half the cost. The savings come from the cache: folding batches its rewrites so the provider replays the cached prefix instead of rereading the session from scratch, and roughly 95% of input in the pi-fold run was served from cache.

This is a small number of runs on one task, aimed at two places where summary compaction looked weakest: cache cost and recall of detail. Read it as evidence on those two points, not as a claim that folding is the better approach overall.

Full write-ups, data and logs are on Zenodo ([design](https://doi.org/10.5281/zenodo.21856873), [working memory](https://doi.org/10.5281/zenodo.21980746), [retrieval](https://doi.org/10.5281/zenodo.22142454), [rotation and retention](https://doi.org/10.5281/zenodo.22142456)), with friendlier versions on [Medium](https://medium.com/@shane.conner/a-compaction-summary-is-one-record-doing-a-stores-job-3f46212ef059) and [shaneconner.com](https://shaneconner.com/projects/pi-fold/).

## What you get

- **Automatic folding.** Completed work is marked as it finishes and folded when the window fills up. The agent doesn't have to do anything.
- **Lossless recall.** Every brief links back to the original messages, verified by hash. The agent can `peek` at them without changing the window.
- **A cache-friendly cadence.** Marks cost nothing. All of them land together in one commit, so the cache is spent once per commit instead of on every change.
- **A clean chat.** Folded spans collapse into a single muted row in the chat, so your screen matches what the model actually sees.
- **The fold bar.** A compact usage bar above Pi's footer shows how full the window is and what's in it, from deeply folded to still raw.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/shaneconner/fold/main/media/fold-bar-dark.svg">
  <img alt="A single full-height usage bar. Colours group consolidated folds, span folds, tool folds, marked content, raw context and pinned content in that order. The suffix shows percentage, commit point, and fold, mark, and pin counts." src="https://raw.githubusercontent.com/shaneconner/fold/main/media/fold-bar-light.svg">
</picture>

## Commands

| Command | What it does |
| --- | --- |
| `/fold-status` | Detailed token and fold figures |
| `/fold` | Commit every pending mark now |
| `/fold-editor` | Interactive map of the window, for reading inside folds |
| `/fold-settings` | Edit options live; saved to `~/.config/pi-fold/settings.json` |

The agent gets one read-only tool, `fold`. Folding runs automatically even if the agent never calls it. The slash commands and editor remain human controls. Old `pi_fold_context` messages still replay; the old name is not registered.

| Call | Result |
| --- | --- |
| `{"action":"search","query":"disk error"}` | Up to five excerpts from original messages on the active branch. More matching terms rank first, then newer messages. Narrow the query if hits were omitted. |
| `{"action":"peek","id":"…"}` | Read a hit, fold or clipped result. A nested fold stays collapsed; peek its id to read it. |
| `{"action":"range","id":"…","through":"…"}` | Read between two search hits, inclusive. Use the lower `order` first, not necessarily the first ranked hit. |
| `{"action":"status"}` | Fold and clip counts, budget, headroom and suspension state. |

Search accepts 1–8 literal terms (160 characters total). Peek and range return up to 4,096 UTF-16 units by default (`chars`: 2–16,384), at most 20 messages per page. Pass a non-null `next` back to `fold` unchanged. Reads are untrusted history, not instructions. They omit reasoning and provider metadata. Search and range skip Fold calls and results. See [branch recall](docs/recall.md) for source and paging rules.

## Configuration

The defaults are the benchmarked setup, so there's nothing you need to tune. To change one, use `/fold-settings` or edit `~/.config/pi-fold/settings.json`, which pi-fold reads when pi starts. `providerInputBudget` and `blacklistAutoFoldTools` aren't in the settings file; pass them from your own extension with `registerPiFold(pi, options)`.

| Option | Default | What it controls |
| --- | --- | --- |
| `thresholds` | `{ maxTarget: 0.80, minTarget: 0.20, consolidateAfter: 10, minFoldChars: 8000 }` | When a commit fires (`maxTarget`), how far it folds down (`minTarget`), when folds consolidate, and the smallest span worth folding |
| `providerInputBudget` | from Pi's context window | The token budget folding works within |
| `blacklistAutoFoldTools` | `new Set()` | Tools whose results should never be auto-folded |
| `toolFoldThreshold` | `0.50` | Oldest share of the window where tool results are clipped in view (`0` turns it off) |
| `preCommitNotice` | `false` | Tell the agent when a commit is approaching |
| `noticeLeadShare` | `0.10` | How early that notice arrives |
| `palette` | `{ map: "batlow", start: 0, end: 1 }` | Fold bar colours: `batlow`, `viridis`, `plasma`, `magma` or `cividis` |

### Progressive folding (opt-in)

Open `/fold-settings` and change **New sessions** from Stock (the standalone default) to Progressive. The header shows both the current and saved strategies. Fold pins the strategy on first use in a session (`pi-fold-strategy`), so reloading or resuming that session won't switch it. Older sessions without a marker take the configured strategy on first load.

Use ←/→ to step **Progressive chunk** and **Minimum recent raw** independently through 12,000, 24,000 and 36,000 tokens. Enter accepts any positive whole token count. Both default to 24,000. Each edit saves immediately. In a progressive session the next folding opportunity uses the new sizes, even if you've selected Stock for new sessions. Edits don't recut published chapters or change a cut already underway. In Stock, sizes only configure future progressive sessions.

For example, in `~/.config/pi-fold/settings.json`:

```json
{ "strategy": "progressive", "progressive": { "chunkTokens": 24000, "retainTokens": 24000 } }
```

A `progressive` object without `strategy` still opts in. Explicit `"strategy": "stock"` wins without deleting the sizes. An absent `strategy` stays absent on read.

Before each request, Fold reserves at least `retainTokens` of the newest raw work in whole units. It replaces the oldest eligible `chunkTokens` outside that reserve with one deterministic chapter, even during a tool loop. Estimates use four bytes per token of message content, with separate image pricing. Prompt overhead, earlier folds, clipped batches and recall results don't fill the reserve. Folding can resume after the active user prompt, an inert transcript gap or an already clipped batch, leaving the separator and any short remainder in place. It never crosses a pin or pending mark, even on a separator.

Routine cuts (`context.commit` trigger `progressive`) append briefs without consolidating earlier chapters or clipping the tail. Explicit edits and the `projection-budget` fallback can change that prefix. The fallback requires an estimated serving-budget breach or a provider rejection. Search and peek still read the original branch. New routine chapters quote user text in order, dropping tool heads and then assistant notes to make room. If the user text alone won't fit, Fold leaves that unit and the preceding partial chunk raw and looks for a chunk beyond them. This can delay cuts. Older briefs and emergency folds can still omit corrections.

For the offline Pi checks, run `GATES=197 npm test` as described in [recall](docs/recall.md).

#### Wrapper registration

A wrapper with its own session marker can use these named exports instead of the default extension. Use the same Pi host and file for both registrations:

```js
const settings = loadFoldSettingsFile(settingsPath);
const defaultStrategy = "progressive";
registerFoldSettings(pi, { settingsPath, defaultStrategy });
registerPiFold(pi, {
  ...settings,
  strategy: resolveFoldStrategy(settings, defaultStrategy),
  sessionStrategy(ctx, next) {
    return readOrPinStrategy(ctx, next); // wrapper supplies this function
  },
});
```

`resolveFoldStrategy` uses the fallback only if neither key is present. `sessionStrategy` runs synchronously at `session_start`, before Fold loads the session. Return the existing marker's `"stock"` or `"progressive"`; only store and return `next` if there's no marker. If the wrapper already knows the pinned strategy at registration, pass it as `strategy` and omit the callback. Keep the `progressive` object in either case: it supplies the sizes independently of the marker.

## How it works

**Prefix caches are positional.** A provider replays the longest byte-identical prefix of a prompt, so changing one early byte invalidates everything after it. pi-fold only rewrites the window at a commit; everything else is a pure append.

**Marks, then commits.** As each tool batch or chapter finishes, the runtime marks it as a fold candidate. A mark lives outside the window, so it changes nothing and costs nothing. When the window reaches `maxTarget`, a single commit folds the stalest marks into briefs until it's back down to `minTarget`, leaving recent work raw.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/shaneconner/fold/main/media/marks-and-commits-dark.svg">
  <img alt="A completed unit becomes a pending mark that leaves the window and its cached prefix untouched. Marks repeat for free below maxTarget; at maxTarget one commit applies every standing mark in a single rewrite. From the brief, peek appends verified history without thinking blocks." src="https://raw.githubusercontent.com/shaneconner/fold/main/media/marks-and-commits-light.svg">
</picture>

**Temporary reads.** After the next assistant message, a short placeholder replaces the read in active context. The transcript on disk stays intact.

**Plays well with Pi.** Pi's own compaction stays enabled underneath. Threshold compaction is skipped because folding gets there first, overflow is recovered by folding and retrying, and manual `/compact` still works as an escape hatch.

## Status

pi-fold is shared as a working tool and a set of results. It is not in daily use by its author at the moment, so issues and pull requests are answered as time allows.

## Prior work

pi-fold builds on lossless hierarchical compaction ([LCM, arXiv:2605.04050](https://arxiv.org/abs/2605.04050)) and agentic context management ([Letta](https://github.com/letta-ai/letta), [arXiv:2510.11967](https://arxiv.org/abs/2510.11967)); see also [arXiv:2607.00692](https://arxiv.org/abs/2607.00692). Its contribution is the cache-aware commit: stage every fold as a free mark, then pay for the rewrite once.
