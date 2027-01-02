# Earlier pending-mark commits in Pi 1.5.2

For the later append-only policy, see the [progressive size sweep](progressive-sweep.md). It reruns these controls and recommends 24k/24k for opt-in progressive mode.

**Keep stock.** Lower settings alone got almost the same peak as the raw-work trigger on one long request (51.1k vs 50.7k), while stock never committed. But neither protected a 24k raw tail on the first cut. Both hid a correction and a refusal while leaving the original instruction visible. In the longest history, the raw trigger eventually kept eight recent samples instead of five at a cut, at the cost of more input and more repeated prefill than settings. This is evidence for a tradeoff, not for changing defaults.

## Reproduce offline

Use Node 22 and an already provisioned Pi **1.5.2** SDK tree as in [gate 197](recall.md#repeated-cuts-in-real-pi-gate-197). From the checkout:

```sh
FOLD_SDK_MODULES="$fixture/node_modules" node tests/working-set.mjs
```

This opt-in comparison uses the gate's temporary profiles, real SDK tool loop, scripted `streamSimple`, blocked network, synthetic first result and pair checks. It copies the extension into a fresh directory per arm. No live settings, native compaction, model calls or new production options. These are single deterministic workloads, not timing measurements. IDs, paths and metadata can shift byte counts slightly.

- **Raw:** no extension or recall schema. Omitted for 96 requests: sample text alone exceeds the window.
- **Stock:** default Fold (80% trigger, 20% aim, of the serving budget).
- **Settings:** only `maxTarget = 48000 / budget`, `minTarget = 24000 / budget` in the temporary settings file. This acts on measured total occupancy, not raw work.
- **Working:** stock with two substitutions in the temporary `active-context.ts`: check current projected raw work ≥48k at routine band top and request a positive drop of raw work minus 24k, as a share of budget. No change to the deterministic briefs, frontier, eligibility, oldest-first `commitPendingMarks`, closing consolidation, projection or hard fence. The latch and 2% reclaim floor still apply. Zero `applyTargetBytes` means **unbounded**, not zero work. No second pass to force the target or spend stable history. The stock conversion to bytes and whole-mark accounting do not guarantee an exact number of raw tokens removed.

Input is `ceil(JSON bytes of [systemPrompt, tools, messages] / 4)` per SDK provider frame, also used for synthetic usage. Work counts just full sample call/result content pairs by the same size convention, not compact history, dialogue glue, metadata or fixed overhead. Each pair is about 3.03k. A cut means previously exact sample text actually disappeared on the wire, not a mark being staged. Raw samples must form a contiguous newest suffix with the latest intact, and visible cut count must match applied commit count. The JSON lines include per-cut before/after input, tail, first changed message, repeated input, trigger and pending/applied mark counts. `peak` and `cumulative` exclude diagnostic reads; the gate's outer `frames` and `peakBytes` include them.

## Observations

160k window, 144k serving budget; 34 samples in one request (35 frames), then separate fixtures of 43 and 96 one-sample requests (86 and 192 frames). Even raw, the single request peaked at 67% of the window. The pin control used 240k with 223,616 serving budget to fit the existing pin cap.

| Fixture | Arm | Staged / cuts | Peak | Cumulative | Repeated | Final raw pairs |
|---|---|---:|---:|---:|---:|---:|
| Single | Raw | 0 / 0 | 107,630 | 1,892,517 | 0 | 34 |
| | Stock | 32 / 0 | 107,824 | 1,899,303 | 0 | 34 |
| | Settings | 32 / 2 | 51,114 | 1,012,576 | 23,068 | 10 |
| | Working | 32 / 2 | 50,704 | 1,018,492 | 26,218 | 12 |
| 43 requests | Raw | 0 / 0 | 140,826 | 6,077,292 | 0 | 43 |
| | Stock | 42 / 1 | 118,150 | 4,622,423 | 10,664 | 10 |
| | Settings | 42 / 3 | 50,265 | 2,540,656 | 38,502 | 11 |
| | Working | 42 / 3 | 54,126 | 2,823,947 | 49,724 | 12 |
| 96 requests | Stock | 95 / 2 | 118,150 | 12,220,047 | 28,069 | 33 |
| | Settings | 95 / 9 | 50,673 | 6,353,857 | 142,926 | 10 |
| | Working | 95 / 10 | 55,283 | 7,385,736 | 219,316 | 8 |
| Pin control | Raw | 0 / 0 | 54,070 | 491,294 | 0 | 17 |
| | Each Fold arm | 13 / 0 | 54,264 | 494,782 | 0 | 17 |

**Every cut**, as provider frame → raw pairs left. Pair counts 3, 4, 5, 6, 7 and 8 correspond to 9,091, 12,121, 15,152, 18,182, 21,212 and 24,242 estimated tokens respectively.

| Fixture | Stock | Settings | Working |
|---|---|---|---|
| Single | none | 18→4, 30→5 | 17→4, 29→6 |
| 43 requests | 73→3 | 31→3, 53→4, 73→4 | 32→4, 56→6, 76→7 |
| 96 requests | 73→3, 137→5 | 31→3, 53→4, 73→4, 93→5, 111→5, 129→5, 147→5, 165→5, 183→5 | 32→4, 56→6, 76→7, 94→7, 112→8, 128→8, 144→8, 160→8, 176→8, 192→8 |

The gap between total input and raw pairs grew from 4,538 to 6,244 at the first and last settings cuts on 96 requests, then largely plateaued across the late cuts. It includes compact history **and** framing. Settings bounded total input well but never retained 24k at a cut. The raw trigger did so only from cut five onward. All applied commits were routine; this does not test a hard overflow.

**Prefix and cache estimate.** The system/schema prefix stayed fixed within each workload. The first changed message (one-based) was #4 at the first settings/working cut, #3 at every subsequent cut and every stock cut. No-cut runs were append-only. Earlier activation therefore does not preserve the whole previously compacted prefix under stock consolidation. Repeated counts identical serialized messages beyond the first mismatch against the immediately preceding frame, once per distinct message. This approximates avoidable prefill with ideal exact-prefix reuse; it ignores partial messages, cache blocks, eviction and provider serialization. It is part of cumulative input, not an extra charge. Smaller total input need not mean lower cost with discounted cache reads. No billed cost or task success was measured.

**Unreclaimable pressure.** In the 17-sample loop the test invoked the existing protection path for the first 16 results before routine activation. Settings and working both deferred (`below-reclaim-floor`); stock never triggered. All 51,512 raw work units remained. The last pair alone could not cover even 2% of budget. No pin was bypassed.

**Recovery versus synthesis.** The first latch value disappeared at the first cut and remained absent at workload end in every cut arm. In all 12 Fold runs `umbriel` found one result, the excerpt omitted the latch, and three `peek` pages reconstructed all 12,036 original UTF-16 units. The generic query `observation` found nothing. These five scripted reads cost another ten frames per Fold run (separately reported `diagnosticInput`). They don't show that a model would know the keyword, page far enough, or retain the answer across ephemeral reads. In both multi-request fixtures the final Fold input contained “Release to blue.” but neither “Correction: release to green instead.” nor “No.” verbatim. Raw at 43 retained all three. A literal synthesis could therefore select the superseded target or miss a refusal; missing exact strings are not proof of a model error. Gate 197 separately checks chronological retrieval after restart.

## Progressive folding: instruction visibility

Run `FOLD_SDK_MODULES="$fixture/node_modules" node tests/working-set.mjs progressive` for just the two multi-request workloads at C = R = 24k. Unlike the stock arms above, the original progressive policy already kept all three user messages in these short exchanges. But with five intervening requests and longer assistant notes, its 2,000-character brief ran out of room before the correction. Gate 197 now tests that case through four cuts and four more after restart. It checks the original request, correction, assistant question and refusal in order on the wire before any lookup. An oversized user turn stays raw while cuts continue beyond it.

| Requests | Progressive | Cuts | Peak | Cumulative | Repeated | Minimum raw pairs at a cut |
|---|---|---:|---:|---:|---:|---:|
| 43 | Before | 4 | 51,072 | 2,912,780 | 91,860 | 8 |
| 43 | User text reserved | 4 | 51,135 | 2,915,321 | 91,863 | 8 |
| 96 | Before | 11 | 54,114 | 7,343,182 | 252,619 | 8 |
| 96 | User text reserved | 11 | 54,315 | 7,361,043 | 252,622 | 8 |

Both workloads still recovered the first result exactly in three pages. The repeated-input estimate barely changed, but it was higher than in the earlier settings and working arms because each cut kept eight raw pairs. These fixtures measure visibility and input size, not whether a model will follow the correction.
