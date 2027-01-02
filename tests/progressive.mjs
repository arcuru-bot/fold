import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";

const chunkTokens = 24_000;
const retainTokens = 24_000;
// Keep the spike from qualifying as a reserve for a routine cut. Crossing the
// stock band alone must not spend this reserve; exceeding the window must.
export const settings = mode => ({ progressive: {
  chunkTokens, retainTokens: mode === "progressive-pressure" ? 96_000 : retainTokens,
} });
export const windowSize = mode => mode === "progressive-pressure" ? 88_000 : 160_000;
const open = "Collect synthetic samples in one request.";
const resume = "Continue collecting synthetic samples.";
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
const messageText = ({ content }) => typeof content === "string" ? content : content[0]?.text;
const briefId = message => message.role === "user"
  ? /^\[[^\n\]]+ fold (f[\w-]+)\]/.exec(messageText(message))?.[1] : undefined;
export const isBrief = message => Boolean(briefId(message));
const briefCount = frame => frame.filter(isBrief).length;
const contentTokens = messages => messages.reduce((total, message) =>
  ["user", "assistant", "toolResult"].includes(message.role) && !isBrief(message)
    ? total + jsonBytes(message.content) / 4 : total, 0);
const sampleId = n => `sample-${n}`;
const number = id => Number(id.slice("sample-".length));
export const sampleArgs = n => n === 1 ? { n } : { n, pad: '"🪐'.repeat(100 * (n % 5)) };

export function assertDialogue(frame, decisions) {
  const visible = frame.filter(m => m.role === "user" || m.role === "assistant").map(messageText).join("\n");
  let previous = -1;
  for (const line of [decisions[0], decisions[1], "Deploy now?", decisions[2]]) {
    const index = visible.indexOf(line);
    assert(index > previous && index === visible.lastIndexOf(line), `missing, repeated or out of order: ${line}`);
    previous = index;
  }
}

export function sampleResult(mode, base, n) {
  if (mode === "progressive-dialogue") return base(n);
  if (mode === "progressive-live") return base(n) + "l".repeat(40_000);
  if (mode === "progressive-held") return base(n) + "h".repeat(n === 1 ? 87_000 : 40_000);
  if (mode === "progressive-pressure") return base(n) + "p".repeat(16_000);
  // Even without cuts, keep the separator fixtures below the pressure fence.
  if (mode === "progressive-gap" || mode === "progressive-clip") return base(n) + "s".repeat(13_000);
  // Uneven UTF-8 and JSON escapes make content bytes different from text length.
  return base(n) + '"🪐'.repeat([0, 1500, 8300, 6200, 3000, 5200][(n - 1) % 6]);
}

export function probe(manager) {
  const events = () => manager.getBranch().filter(e => e.customType === "pi-fold-context-event").map(e => e.data);
  const commits = () => events().filter(e => e.kind === "context.commit" && e.deferred === false);
  const captured = [];
  let seen = commits().length;
  return {
    events, commits, captured,
    capture(wire) {
      const applied = commits();
      // Serialize the real provider envelope and messages, not the fold records
      // or just the text of the new brief. Compare identical message boundaries.
      const envelope = JSON.stringify([wire.systemPrompt, wire.tools]);
      const messages = wire.messages.map(message => JSON.stringify(message));
      captured.push({ envelope, messages, applied: applied.slice(seen) });
      seen = applied.length;
      return Buffer.byteLength(envelope) + 3 + Buffer.byteLength(messages.join(","));
    },
    prefix(index, length) {
      const { envelope, messages } = captured[index];
      return [envelope, ...messages.slice(0, length)].join("\n");
    },
  };
}

export async function run({ mode, session, manager, frames, sizes, projection, saved, result, call, text, decisions, respond, chapterSources, leaveSibling, foldState }) {
  let latest = saved?.n ?? 0;
  const sample = () => call("sample", sampleId(++latest), sampleArgs(latest));
  async function collect(count, prompt) {
    const start = frames.length;
    const through = latest + count;
    respond(() => latest < through ? sample() : null);
    await session.prompt(prompt);
    assert.equal(frames.length - start, count + 1, "missing provider frames in tool loop");
  }
  function exactPairs(frame) {
    return frame.flatMap((message, i) => {
      if (message.role !== "toolResult" || message.toolName !== "sample" ||
          !message.toolCallId.startsWith("sample-")) return [];
      const n = number(message.toolCallId);
      assert.deepEqual(message.content, [text(result(n))], `sample ${n}: result changed`);
      assert.deepEqual(frame[i - 1]?.content, [call("sample", sampleId(n), sampleArgs(n))], `sample ${n}: call changed`);
      return [{ n, messages: frame.slice(i - 1, i + 1) }];
    });
  }
  const assertOpen = (frame, prompt) => assert(frame.some(message => message.role === "user" &&
    messageText(message) === prompt), "active user message disappeared");

  if (mode === "progressive-live") {
    // Each sample is just over 13k tokens: 24/24 cuts two and keeps two;
    // 12/36 must instead cut one and keep three, even after reopening.
    if (!saved) {
      await collect(4, open);
      assert.deepEqual(exactPairs(frames.at(-1)).map(p => p.n), [3, 4]);
      assert.equal(briefCount(frames.at(-1)), 1);
      const length = frames.at(-1).findLastIndex(isBrief) + 1;
      const bytes = projection.prefix(frames.length - 1, length);
      await session.prompt("/fold-settings");
      await collect(2, resume);
      assert.deepEqual(exactPairs(frames.at(-2)).map(p => p.n), [3, 4, 5], "cut before 36k could remain raw");
      assert.equal(projection.prefix(frames.length - 1, length), bytes);
    } else {
      await collect(1, resume);
      assert.equal(projection.prefix(frames.length - 1, saved.length), saved.bytes);
    }
    const frame = frames.at(-1);
    const pairs = exactPairs(frame);
    assert.deepEqual(pairs.map(p => p.n), [latest - 2, latest - 1, latest]);
    assert(contentTokens(pairs.flatMap(p => p.messages)) >= 36_000);
    assert.equal(briefCount(frame), saved ? 3 : 2);
    const { applied } = projection.captured.at(-1);
    assert.deepEqual(applied.map(e => e.trigger), ["progressive"]);
    assert(applied[0].chunk_tokens >= 12_000 && applied[0].chunk_tokens < 24_000);
    assert(applied[0].retained_tokens >= 36_000);
    if (!saved) {
      const length = frame.findLastIndex(isBrief) + 1;
      writeFileSync("restart.json", JSON.stringify({ file: manager.getSessionFile(), n: latest,
        length, bytes: projection.prefix(frames.length - 1, length) }));
    }
    return { chunk: applied[0].chunk_tokens, retained: applied[0].retained_tokens };
  }

  if (mode === "progressive-held") {
    await collect(1, "Collect the oldest sample.");
    assert(contentTokens(exactPairs(frames.at(-1)).flatMap(pair => pair.messages)) >= chunkTokens);
    assert.equal(projection.commits().length, 0, "cut with insufficient retained work");
    await session.prompt("/fold-editor");
    assert(projection.events().some(event => event.kind === "context.pin" && event.pin &&
      event.protected_refs_after === 1), "fixture did not pin the oldest result");
    await collect(4, open);
    const pairs = exactPairs(frames.at(-1));
    assert.deepEqual(pairs.map(pair => pair.n), [1, 2, 3, 4, 5]);
    const tail = contentTokens(pairs.slice(1).flatMap(pair => pair.messages));
    assert(tail >= retainTokens + chunkTokens, "fixture must offer enough work to skip a pin");
    assert.equal(projection.commits().length, 0, "pinned head was folded");
    assert.equal(briefCount(frames.at(-1)), 0);
    await session.prompt("/fold-editor"); // Release the pin without changing its content.
    await collect(0, resume);
    assert(projection.events().some(event => event.kind === "context.pin" && !event.pin &&
      event.protected_refs_after === 0), "fixture did not release the pin");
    assert.deepEqual(projection.commits().map(event => event.trigger), ["progressive"]);
    assert.equal(briefCount(frames.at(-1)), 1);
    assert.deepEqual(exactPairs(frames.at(-1)).map(pair => pair.n), [2, 3, 4, 5]);
    assertOpen(frames.at(-1), resume);
    return { pinned: true, tailTokens: tail };
  }

  if (mode === "progressive-pressure") {
    for (let i = 0; i < 8; i++) await collect(1, `Collect pressure sample ${i + 1}.`);
    const before = frames.at(-1);
    assert.equal(exactPairs(before).length, 8);
    assert(sizes.at(-1) / 4 > 0.8 * (windowSize(mode) - 16_384));
    assert.equal(projection.commits().length, 0, "fixture cut before the pressure spike");
    const spike = `Keep this open user message exact.\n${"p".repeat(244_000)}`;
    assert(contentTokens(before) + jsonBytes(spike) / 4 > windowSize(mode), "fixture did not create real pressure");
    await collect(0, spike);
    const applied = projection.captured.at(-1).applied;
    assert(applied.length && applied.every(event => event.trigger === "projection-budget"), "stock fence did not apply");
    const after = frames.at(-1);
    assertOpen(after, spike);
    assert(contentTokens(after) < contentTokens(before) + jsonBytes(spike) / 4, "fence did not reclaim raw work");
    assert(sizes.at(-1) / 4 < applied.at(-1).budget_tokens, "projected request did not fit the serving budget");
    return { pressureCommits: applied.length };
  }

  if (mode === "progressive-gap" || mode === "progressive-clip") {
    const gap = mode === "progressive-gap";
    if (gap) {
      await collect(1, "Collect one short sample before the interruption.");
      assert(contentTokens(frames.at(-1)) < chunkTokens, "fixture residue was not short");
      await session.sendCustomMessage({ customType: "fixture-gap", content: "Inert custom separator", display: false });
      session.recordBashResult("fixture command (not executed)", {
        output: "Inert bash separator", exitCode: 0, cancelled: false, truncated: false,
      });
    }
    const start = frames.length;
    const residue = latest;
    await collect(0, "Continue after the interruption."); // Give the editor a current Pi context event.
    const guard = () => gap ? foldState().protected.length : (foldState().pendingMarks?.length ?? 0);
    await session.prompt("/fold-editor");
    assert.equal(guard(), 1, "fixture did not hold the separator");
    const heldSamples = 8;
    await collect(heldSamples, open);
    const heldTail = exactPairs(frames.at(-1)).filter(pair => pair.n > residue).flatMap(pair => pair.messages);
    assert(contentTokens(heldTail) >= chunkTokens + retainTokens, "not enough work beyond the held separator");
    assert.equal(projection.commits().length, 0, "skipped a pin or claim on the separator");
    await session.prompt("/fold-editor");
    assert.equal(guard(), 0, "fixture did not release the separator");
    const next = frames.length;
    await collect(17 - heldSamples, resume);

    const first = frames[start];
    const seam = first.findIndex(message => gap ? messageText(message)?.includes("Inert bash separator")
      : message.toolCallId === "clip-peer");
    assert(seam >= 0, "separator absent from provider frame");
    if (gap) {
      assert(first.some(message => messageText(message)?.includes("Inert custom separator")));
    } else {
      const clipped = first.find(message => message.toolCallId === "clip-first");
      assert(clipped && messageText(clipped).includes("more chars clipped"), "historical batch was not clipped on the wire");
      assert.deepEqual(first[seam].content, [text(result(1))], "untouched batch peer changed");
    }
    let length = seam + 1;
    let prefix = projection.prefix(start, length);
    let previousNewestFolded = residue;
    const cutSizes = [];
    for (let i = start; i < frames.length; i++) {
      const frame = frames[i];
      assert(projection.prefix(i, length) === prefix, `frame ${i}: changed separator or earlier brief`);
      const pairs = exactPairs(frame).filter(pair => pair.n > residue);
      const last = i < next ? residue + Math.max(0, i - start - 1) : residue + heldSamples + i - next;
      const through = last - pairs.length;
      assert.deepEqual(pairs.map(pair => pair.n), pairs.map((_, j) => through + j + 1),
        "newest work is not a contiguous exact suffix");
      const { applied } = projection.captured[i];
      if (!applied.length) {
        assert.equal(through, previousNewestFolded, "work vanished without a commit");
        continue;
      }
      assert.deepEqual(applied.map(event => event.trigger), ["progressive"]);
      assert(through > previousNewestFolded, "cut did not advance within the post-separator work");
      const tail = contentTokens(pairs.flatMap(pair => pair.messages));
      assert(tail >= retainTokens, `frame ${i}: retained only ${tail} tokens beyond the separator`);
      const nextLength = frame.findLastIndex(isBrief) + 1;
      assert(nextLength > length && briefCount(frame) === cutSizes.length + 1, "expected one appended brief");
      length = nextLength;
      prefix = projection.prefix(i, length);
      previousNewestFolded = through;
      cutSizes.push({ frame: i + 1, inputBytes: sizes[i], rawTokens: tail });
    }
    assert(Math.max(...sizes) / 4 < 0.8 * windowSize(mode), "resumption needed pressure");
    assert(cutSizes.length >= 3, `only ${cutSizes.length} routine cuts after the ${gap ? "inert gap" : "clipped batch"}`);
    assert.equal(projection.commits().length, cutSizes.length);
    return { cutSizes };
  }

  const dialogue = mode === "progressive-dialogue";
  const oversized = `Additional constraint: ${"x".repeat(2100)}. Keep the freeze.`;
  if (dialogue && !saved) {
    // Put the correction and refusal behind enough tool heads and assistant
    // notes to exhaust the ordinary chapter brief, still within one chunk.
    const prompts = [decisions[0], ...Array.from({ length: 5 }, (_, i) => `Collect sample ${i + 2}.`), ...decisions.slice(1)];
    for (const [i, prompt] of prompts.entries()) {
      respond(() => latest === i ? sample() : text(prompt === decisions[1] ? "Deploy now?" : "Observation. ".repeat(15)));
      await session.prompt(prompt);
    }
    assert.equal(frames.length, 16);
    await collect(0, oversized); // Too large for a brief; resume folding beyond it.
    assert.equal(projection.commits().length, 0);
  }
  const start = frames.length;
  const initial = latest;
  await collect(dialogue ? 32 : saved ? 12 : 57, saved ? resume : open);
  let { checkpoint = null, dropped = 0, briefs = 0 } = saved ?? {};
  const cutSizes = [];
  let minTail = Infinity;
  let sawRetainShortfall = false;
  const chapters = [];
  for (const [i, frame] of frames.entries()) {
    if (i < start) continue;
    if (dialogue) {
      assertDialogue(frame, decisions);
      assertOpen(frame, oversized);
    }
    if (checkpoint) assert.equal(projection.prefix(i, checkpoint.length), checkpoint.bytes,
      `frame ${i}: provider prefix through earlier briefs changed`);
    assertOpen(frame, saved ? resume : open);
    const pairs = exactPairs(frame);
    const last = initial + i - start;
    const gone = last - pairs.length;
    assert(gone >= dropped, `frame ${i}: a folded result reappeared`);
    assert.deepEqual(pairs.map(pair => pair.n), Array.from({ length: pairs.length }, (_, j) => gone + j + 1),
      `frame ${i}: newest work is not a contiguous exact suffix`);
    const { applied } = projection.captured[i];
    const tail = contentTokens(pairs.flatMap(pair => pair.messages));
    if (!applied.length) {
      assert.equal(gone, dropped, `frame ${i}: work vanished without a commit`);
      assert.equal(briefCount(frame), briefs, `frame ${i}: unexpected brief`);
      if (!cutSizes.length && tail >= chunkTokens && contentTokens(frame) < chunkTokens + retainTokens) sawRetainShortfall = true;
      continue;
    }
    assert.deepEqual(applied.map(event => event.trigger), ["progressive"], `frame ${i}: not one routine commit`);
    assert(gone > dropped, `frame ${i}: progressive commit did not replace the oldest work`);
    assert(applied[0].freed_bytes > 0 && applied[0].chunk_tokens >= chunkTokens &&
      applied[0].retained_tokens >= retainTokens, `frame ${i}: commit did not report positive progress`);
    assert(tail >= retainTokens, `frame ${i}: retained only ${tail} tokens of exact new work`);
    assert.equal(briefCount(frame), ++briefs, `frame ${i}: expected one new brief`);
    const length = frame.findLastIndex(isBrief) + 1;
    const priorLength = checkpoint?.length ?? 0;
    assert(length > priorLength, `frame ${i}: new brief not after the immutable prefix`);
    chapters.push({ id: briefId(frame[length - 1]), from: dropped + 1, through: gone });
    checkpoint = { length, bytes: projection.prefix(i, length) };
    dropped = gone;
    minTail = Math.min(tail, minTail);
    cutSizes.push({ frame: i + 1, inputBytes: sizes[i], rawTokens: tail });
  }
  assert.equal(projection.commits().length, briefs, "applied commit absent from provider projections");
  assert(!projection.events().some(event => event.kind === "context.receipt"), "routine cuts generated receipts");
  const sources = chapterSources();
  assert.equal(sources.size, briefs, "routine commits must each produce one standalone chapter");
  for (const { id, from, through } of chapters) {
    const source = sources.get(id);
    assert(source, `${id}: no durable source for the provider brief`);
    assert(contentTokens(source) >= chunkTokens, `${id}: closed an undersized chapter`);
    const expected = Array.from({ length: through - from + 1 }, (_, i) => sampleId(from + i));
    assert.deepEqual(source.filter(message => message.role === "toolResult").map(message => message.toolCallId), expected);
    assert.deepEqual(source.flatMap(message => message.role === "assistant"
      ? message.content.filter(block => block.type === "toolCall").map(block => block.id) : []), expected,
    `${id}: durable source must contain the closed calls and results it replaced`);
  }
  assert(!frames.some(frame => frame.some(message => message.role === "user" &&
    /Recent automatic context actions/.test(messageText(message)))), "routine cut projected an automatic receipt");
  assert(Math.max(...sizes) / 4 < 0.8 * windowSize(mode), "routine cuts needed a pressure crossing");
  if (!saved) {
    if (!dialogue) assert(sawRetainShortfall, "fixture never tested a chunk with an insufficient tail");
    assert.equal(chapters[0]?.through, dialogue ? 8 : 3, "unexpected first chapter boundary");
    // The stock default consolidates after ten roots. Every old brief must still
    // be present, unchanged and in order after passing that count.
    assert(cutSizes.length > (dialogue ? 1 : 10), `only ${cutSizes.length} routine cuts`);
    const other = leaveSibling();
    manager.appendCustomEntry("fixture-resume");
    writeFileSync("restart.json", JSON.stringify({ file: manager.getSessionFile(), n: latest, checkpoint, dropped, briefs, other }));
  } else {
    assert(cutSizes.length >= 3, "progress stopped after the first post-restart turn boundary");
  }
  return { cuts: cutSizes.length, minTail, cutSizes, checkpoint, newest: latest };
}

// Use the real editor command/persistence path without a TUI.
export const editorUi = (manager, mode, foldState) => ({
  setWidget() {},
  notify() {},
  async custom(build) {
    if (mode === "progressive-live") {
      const screen = build({}, { fg: (_, text) => text, bold: text => text }, {}, () => {});
      const render = () => screen.render(120).join("\n");
      assert.match(render(), /Current: Progressive/);
      assert.doesNotMatch(render(), /Start folding at/);
      // Save Stock for new sessions, then change both active sizes.
      for (const key of ["C", "B", "D", "B", "C"]) screen.handleInput(`\x1b[${key}`);
      assert.match(render(), /Current: Progressive .*12000.*36000.*New sessions: Stock/);
      screen.handleInput("\x1b");
      return;
    }
    const { actions } = build(undefined, {}, { matches: () => false }, () => {});
    const entries = manager.getBranch();
    if (mode === "progressive-clip") {
      const mark = foldState().pendingMarks?.[0];
      if (mark) await actions.onWithdrawMark(mark.id);
      else {
        const assistant = entries.find(e => e.message?.content?.[0]?.id === "clip-first");
        const peer = entries.find(e => e.message?.toolCallId === "clip-peer");
        await actions.onStageMark(assistant.id, peer.id);
      }
    } else {
      const target = entries.find(e => mode === "progressive-gap"
        ? e.message?.role === "bashExecution" : e.message?.toolCallId === "sample-1");
      assert(target, "no separator or oldest result to pin");
      await actions.onTogglePin(target.id);
    }
  },
});
