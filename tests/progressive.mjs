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
const isBrief = message => Boolean(briefId(message));
const briefCount = frame => frame.filter(isBrief).length;
const contentTokens = messages => messages.reduce((total, message) =>
  ["user", "assistant", "toolResult"].includes(message.role) && !isBrief(message)
    ? total + jsonBytes(message.content) / 4 : total, 0);
const sampleId = n => `sample-${n}`;
const number = id => Number(id.slice("sample-".length));
export const sampleArgs = n => n === 1 ? { n } : { n, pad: '"🪐'.repeat(100 * (n % 5)) };

export function sampleResult(mode, base, n) {
  if (mode === "progressive-held") return base(n) + "h".repeat(n === 1 ? 87_000 : 40_000);
  if (mode === "progressive-pressure") return base(n) + "p".repeat(16_000);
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

export async function run({ mode, session, manager, frames, sizes, projection, saved, result, call, text, respond, chapterSources, leaveSibling }) {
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
      if (message.role !== "toolResult" || message.toolName !== "sample") return [];
      const n = number(message.toolCallId);
      assert.deepEqual(message.content, [text(result(n))], `sample ${n}: result changed`);
      assert.deepEqual(frame[i - 1]?.content, [call("sample", sampleId(n), sampleArgs(n))], `sample ${n}: call changed`);
      return [{ n, messages: frame.slice(i - 1, i + 1) }];
    });
  }
  const assertOpen = (frame, prompt) => assert(frame.some(message => message.role === "user" &&
    messageText(message) === prompt), "active user message disappeared");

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

  await collect(saved ? 12 : 57, saved ? resume : open);
  let { checkpoint = null, dropped = 0, briefs = 0 } = saved ?? {};
  const cutSizes = [];
  let minTail = Infinity;
  let sawRetainShortfall = false;
  const chapters = [];
  for (const [i, frame] of frames.entries()) {
    if (checkpoint) assert.equal(projection.prefix(i, checkpoint.length), checkpoint.bytes,
      `frame ${i}: provider prefix through earlier briefs changed`);
    assertOpen(frame, saved ? resume : open);
    const pairs = exactPairs(frame);
    const last = (saved?.n ?? 0) + i;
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
    assert(sawRetainShortfall, "fixture never tested a chunk with an insufficient tail");
    assert.equal(chapters[0]?.through, 3, "first chapter must count assistant call content as well as results");
    // The stock default consolidates after ten roots. Every old brief must still
    // be present, unchanged and in order after passing that count.
    assert(cutSizes.length > 10, `only ${cutSizes.length} routine cuts`);
    const other = leaveSibling();
    manager.appendCustomEntry("fixture-resume");
    writeFileSync("restart.json", JSON.stringify({ file: manager.getSessionFile(), n: latest, checkpoint, dropped, briefs, other }));
  } else {
    assert(cutSizes.length >= 3, "progress stopped after the first post-restart turn boundary");
  }
  return { cuts: cutSizes.length, minTail, cutSizes, checkpoint, newest: latest };
}

// Drive only the editor's pin action, with the real command/persistence path
// and no TUI or source instrumentation.
export const pinUi = manager => ({
  setWidget() {},
  notify() {},
  async custom(build) {
    const target = manager.getBranch().find(e => e.message?.toolCallId === "sample-1");
    assert(target, "no oldest result to pin");
    const view = build(undefined, {}, { matches: () => false }, () => {});
    await view.actions.onTogglePin(target.id);
  },
});
