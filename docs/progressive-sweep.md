# Progressive Fold: how much to cut, how much to keep

**Keep 24k chunks and a 24k minimum raw suffix for progressive mode.** This is a recommendation for the opt-in policy, not a switch away from stock. In 96 requests it cut 11 times, always leaving eight exact recent pairs, with a peak of 54,309. The old 48→24 raw trigger peaked at 55,281 but kept only four pairs at the first cut, rewrote earlier briefs nine times and hid a correction and a refusal. Stock peaked at 118,148.

The choice depends on what matters most:

- Keep the earlier 24k recency goal. At 12k only four uniform pairs survive a cut. At 36k twelve survive, but even with the same 24k chunk the 96-request peak rises to 66,916. The uneven workload shows why the guarantee is in bytes, not pairs: 24/24 left five, six and six pairs (24,599, 25,982 and 28,382 estimated tokens).
- At that 24k floor, a 12k chunk lowers the long-history peak to 42,652 but doubles the interruptions (22 cuts) and estimated repeated input (505,231). A 36k chunk reduces them to seven and 160,759 but raises the peak to 66,580. With 24k chunks the first cut comes after 16 uniform samples and subsequent cuts every eight. That keeps the peak close to the old target without cutting every four samples or waiting for 20 to start.
- There is no measured quality or billing optimum here. For instance 12/36 buys twelve recent pairs at almost the same peak as 24/24, but cuts 21 times and repeats about three times as much input. Prefer it only if that extra recency warrants twice the disruption. None of these comparisons assumes cache hits or uses price as a veto.

## Reproduce

Measured `pi-fold` 4.4.4, extension `8451db152fc395d1730a4008bc201fbc67a0cdeb`, harness `21ecf339a4bc0a86cb5434ae01717357c0ac699b`, Node 22.23.4, `@earendil-works/pi-coding-agent` 1.5.2. From the checkout with the [separate SDK fixture](recall.md#repeated-cuts-in-real-pi-gate-197) already provisioned:

```sh
export FOLD_SDK_MODULES="$fixture/node_modules"
node tests/working-set.mjs sweep > sweep.jsonl
GATES=197 npm test
```

Append `loop`, `requests`, `history`, `pinned` or `variable` after `sweep` for one fixture. The [recorded JSON lines](progressive-sweep.jsonl) contain all 64 runs, including the 45 progressive runs. To list **every cut** as fixture, arm, chunk, floor, one-based provider frame, exact raw pairs remaining and estimated suffix tokens:

```sh
jq -r '. as $r | .cuts[] | [$r.mode,$r.arm,$r.chunkTokens,$r.retainTokens,.frame,.tail,.work] | @tsv' sweep.jsonl
```

All rows below are **reruns**, including stock and both earlier controls. The [historical comparison](working-set.md) at `b4dcec47d5719f7757db2e0ebfc159fad6be54a8` used the same synthetic samples, deterministic briefs, provider boundary and size estimates, but not this restart sweep. For example its 96-request working arm had 10 cuts and a 55,283 peak. Small differences in serialized metadata are expected. These are single scripted runs, not timing samples.

Each arm runs a real Pi SDK session in a fresh profile with a scripted `streamSimple`, no native compaction, empty executable path and blocked network. The second process reopens the same session. No model, live transcript or installed settings are involved. Raw omits Fold and its tool schema; stock uses default Fold. Settings sets the stock occupancy band to 48k→24k; working substitutes a 48k raw-work trigger and a drop toward 24k in a temporary extension copy. Neither protects a suffix. **C/R** means `progressive.chunkTokens` / `progressive.retainTokens` in thousands; no trigger substitution.

## Results

Loop: 34 samples in one request (35 frames). Requests and history: 43 and 96 single-sample requests (86 and 192 frames). Raw 96 would exceed the 160k window on sample text alone. Variable: one 28-sample loop (29 frames), appending 0, 500, 2300, 1200 repetitions of `"🪐` cyclically to the result, so UTF-8 and JSON escaping change whole-pair boundaries. Serving budget 144k except for the pin control below.

Peak and sum count `ceil(JSON bytes of [systemPrompt, tools, messages] / 4)` per workload frame. Repeat estimates re-prefill: identical serialized messages after the first difference from the preceding frame, counted once per distinct message. It is part of the sum. It omits new summaries, partial matches, provider encoding, eviction and cache-block effects. **Min** counts just call/result content in the shortest raw suffix by bytes at a cut. **Pairs** gives minimum at a cut / final count. **Rewrites** counts frames changing an already published prefix through the last brief, not the first replacement of raw work. Restart diagnostics are separate.

| Fixture | C/R or control | Cuts | Peak | Sum | Repeat | Min | Pairs | Rewrites |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Loop | raw | 0 | 107624 | 1892307 | 0 | – | –/34 | 0 |
| | stock | 0 | 107818 | 1899093 | 0 | – | –/34 | 0 |
| | settings | 2 | 51104 | 1012261 | 23068 | 12121 | 4/10 | 1 |
| | working | 2 | 50694 | 1018206 | 26214 | 12121 | 4/12 | 1 |
| | 12/12 | 7 | 24029 | 598126 | 66138 | 12117 | 4/6 | 0 |
| | 12/24 | 6 | 36418 | 932679 | 132293 | 24237 | 8/10 | 0 |
| | 12/36 | 5 | 48807 | 1217634 | 173243 | 36358 | 12/14 | 0 |
| | 24/12 | 3 | 36021 | 779887 | 28349 | 12120 | 4/10 | 0 |
| | **24/24** | 3 | 48623 | 1078335 | 66149 | 24241 | 8/10 | 0 |
| | 24/36 | 2 | 60890 | 1351913 | 69299 | 36362 | 12/18 | 0 |
| | 36/12 | 2 | 48410 | 927868 | 18900 | 12121 | 4/10 | 0 |
| | 36/24 | 2 | 61012 | 1226743 | 44100 | 24242 | 8/10 | 0 |
| | 36/36 | 1 | 73161 | 1488208 | 34650 | 36363 | 12/22 | 0 |
| Requests | raw | 0 | 140820 | 6076776 | 0 | – | –/43 | 0 |
| | stock | 1 | 118144 | 4622054 | 10660 | 9091 | 3/10 | 0 |
| | settings | 3 | 50259 | 2540491 | 38506 | 9091 | 3/11 | 2 |
| | working | 3 | 54120 | 2823431 | 49724 | 12121 | 4/12 | 2 |
| | 12/12 | 9 | 26076 | 1613823 | 89167 | 12117 | 4/7 | 0 |
| | 12/24 | 8 | 38855 | 2520444 | 183720 | 24237 | 8/11 | 0 |
| | 12/36 | 7 | 51634 | 3324833 | 252160 | 36358 | 12/15 | 0 |
| | 24/12 | 4 | 38406 | 2094045 | 39631 | 12120 | 4/11 | 0 |
| | **24/24** | 4 | 51129 | 2914805 | 91863 | 24241 | 8/11 | 0 |
| | 24/36 | 3 | 64076 | 3709895 | 108071 | 36362 | 12/19 | 0 |
| | 36/12 | 3 | 51017 | 2511616 | 29724 | 12121 | 4/7 | 0 |
| | 36/24 | 2 | 63960 | 3397807 | 45929 | 24242 | 8/19 | 0 |
| | 36/36 | 2 | 76512 | 4014184 | 72045 | 36363 | 12/19 | 0 |
| History | stock | 2 | 118148 | 12219464 | 28073 | 9091 | 3/33 | 1 |
| | settings | 9 | 50671 | 6352648 | 142922 | 9091 | 3/10 | 8 |
| | working | 10 | 55281 | 7384833 | 219325 | 12121 | 4/8 | 9 |
| | 12/12 | 23 | 29870 | 4074855 | 227869 | 12117 | 4/4 | 0 |
| | 12/24 | 22 | 42652 | 6336006 | 505231 | 24237 | 8/8 | 0 |
| | 12/36 | 21 | 55431 | 8494981 | 756487 | 36358 | 12/12 | 0 |
| | 24/12 | 11 | 41247 | 5101747 | 108987 | 12120 | 4/8 | 0 |
| | **24/24** | 11 | 54309 | 7359661 | 252613 | 24241 | 8/8 | 0 |
| | 24/36 | 10 | 66916 | 9438453 | 360233 | 36362 | 12/16 | 0 |
| | 36/12 | 7 | 53518 | 6208276 | 69356 | 12121 | 4/12 | 0 |
| | 36/24 | 7 | 66580 | 8366965 | 160759 | 24242 | 8/12 | 0 |
| | 36/36 | 7 | 79642 | 10525893 | 252168 | 36363 | 12/12 | 0 |
| Variable | raw | 0 | 130723 | 1874498 | 0 | – | –/28 | 0 |
| | stock | 1 | 115464 | 1568244 | 8407 | 11641 | 3/5 | 0 |
| | settings | 2 | 52422 | 875705 | 18862 | 11311 | 2/10 | 1 |
| | working | 3 | 50636 | 825480 | 30668 | 10261 | 2/5 | 2 |
| | 12/12 | 6 | 32332 | 664240 | 71995 | 18117 | 4/5 | 0 |
| | 12/24 | 5 | 43883 | 875065 | 117739 | 25976 | 6/9 | 0 |
| | 12/36 | 5 | 50725 | 1049140 | 152991 | 36236 | 8/9 | 0 |
| | 24/12 | 4 | 42592 | 727492 | 46048 | 14338 | 3/5 | 0 |
| | **24/24** | 3 | 54143 | 965122 | 64647 | 24599 | 5/11 | 0 |
| | 24/36 | 3 | 61971 | 1144047 | 97947 | 36239 | 8/11 | 0 |
| | 36/12 | 3 | 45621 | 773954 | 21149 | 13290 | 3/4 | 0 |
| | 36/24 | 2 | 59987 | 1068920 | 43499 | 24931 | 6/12 | 0 |
| | 36/36 | 2 | 70488 | 1216404 | 64499 | 36241 | 8/12 | 0 |
| Pinned | raw | 0 | 54057 | 491074 | 0 | – | –/17 | 0 |
| | Fold except 36/36 | 0 | 54258 | 494674 | 0 | – | –/17 | 0 |
| | 36/36 | 0 | 54254 | 494638 | 0 | – | –/17 | 0 |

## What survived

**Progress and prefix.** All 36 eligible progressive runs cut on schedule. The harness independently packs exact pair bytes to reach C and then R; dialogue overhead never crosses a threshold in these fixtures. It checks the frame and remaining pair count against this schedule, the applied event and actual removal. All 225 cuts appended a brief without changing any earlier published prefix. The system and schema stayed fixed. No floor violations, broken tool pairs, missing newest results or emergency commits. All 38 control cuts used `band-top`. The absence of emergencies here does not test overflow; gate 197 separately exercised one pressure commit.

**Pins and deferrals.** The 17-sample loop used a 240k window (223,616 serving budget) to fit the pin cap. In each Fold arm the temporary hook pinned the first seven results before even 12/12 could cut, then extended to 16 rather than waiting until sample 16 as in the historical run. All 51,512 work units stayed raw. Only settings and working logged a deferred commit, one `below-reclaim-floor` each. Progressive simply stopped at the pin; some larger pairs would not yet have qualified even without it.

**Instructions.** On both multi-request fixtures, every progressive pair kept the original blue instruction, green correction, “Deploy now?” and “No.” once and in order from the refusal onward, including after restart. The harness also checked every submitted user prompt during the workload. Raw at 43 kept the exchange. In all six stock/settings/working multi-request runs, only the original of the three user lines remained verbatim at the end. These controls fail the visibility requirement even though recovery works. The single-request fixtures contain no such exchange.

**Recovery.** All 60 Fold sessions found the first result by `umbriel` after restart and reconstructed its 12,036 UTF-16 units in three `peek` pages. Each cut run verified that the fact was hidden on restart before retrieval. The multi-request runs also retrieved the exchange chronologically by search and range. A sibling-branch lookup failed as required. Raw has no retrieval tool; all four raw restarts still showed the first and last results. These checks demonstrate access, not whether a model would search, paginate or follow the correction.

Only controls committed during the separate diagnostic prompts: once each for stock history and settings requests/history/variable, twice each for pinned settings and working. All were `band-top`. The last two folded the unpinned 17th result while all 16 pins remained exact. No progressive restart changed the published prefix or committed during reads. See `restart` in the ledger for diagnostic input and triggers, `cuts` for before/after and first changed message, and `rewrites` for the affected workload frames.
