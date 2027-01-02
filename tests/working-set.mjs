// Run with node tests/working-set.mjs. Gate 197's child imports this same
// file in a throwaway profile for each arm. Never load live Pi settings.
import assert from "node:assert/strict";
import { assertDialogue, settings } from "./progressive.mjs";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [, , mode, , arm] = process.argv;
const scenarios = { loop: 34, requests: 43, history: 96, pinned: 17 };
export const windowSize = mode === "pinned" ? 240_000 : 160_000;
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const tokens = size => Math.ceil(size / 4);
const sum = values => values.reduce((a, b) => a + b, 0);
const prompt = wire => [wire.systemPrompt, wire.tools];
const prefixes = [];
export function inputBytes(wire) {
  prefixes.push(JSON.stringify(prompt(wire)));
  return bytes([...prompt(wire), wire.messages]);
}

// The changing work in these fixtures is one sample per call. Count only
// complete pairs, never compact history, orphaned heads, or prompt overhead.
function work(messages) {
  let size = 0;
  for (const [i, message] of messages.entries()) {
    if (message.role !== "toolResult" || message.toolName !== "sample") continue;
    const value = message.content[0]?.text;
    if (/^sample \d+\n/.test(value) && value.length >= 12000) {
      size += bytes(messages[i - 1].content) + bytes(message.content);
    }
  }
  return tokens(size);
}

// Instrument only a temporary copy. Leave the latch, floor, fill,
// eligibility, ordering, closing pass and hard fence in the real extension.
function instrument(root, scenario, variant) {
  const file = join(root, "extensions/active-context.ts");
  let source = readFileSync(file, "utf8");
  function replace(anchor, replacement) {
    assert.equal(source.split(anchor).length, 2, anchor);
    source = source.replace(anchor, replacement);
  }
  if (scenario === "pinned") {
    replace("advanceFoldFrontier(snapshot);", `
      const pins = snapshot.mapped.filter(m => m.message.toolName === "sample");
      if (pins.length === 16 && !persistence.state.protected.length) {
        await applyProtectionChange(snapshot, pins.map(m => m.ref.entryId), true, ctx);
      }
      advanceFoldFrontier(snapshot);`);
  }
  if (variant === "working") {
    replace("if (!epochCommitDue(snapshot, measurements.latestRatio)) return false;", `
      if (globalThis.rawWork(projectActiveContext(snapshot, persistence.state)) < 48000) return false;`);
    replace("const freeingTarget = commitCoverage", `const freeingTarget = trigger === "band-top"
      ? Math.max(1, globalThis.rawWork(projectActiveContext(snapshot, state)) - 24000) / budgetTokens
      : commitCoverage`);
  }
  writeFileSync(file, source);
}
if (arm === "working") globalThis.rawWork = work;

// At message granularity only. Count identical messages beyond the first
// mismatch once each, not new summaries or the appended turn.
function rewrite(before, after) {
  const a = before.map(m => JSON.stringify(m));
  const b = after.map(m => JSON.stringify(m));
  const start = a.findIndex((v, i) => b[i] !== v);
  if (start < 0) return null;
  const old = new Set(a.slice(start));
  return { first: start + 1, repeated: tokens(sum(b.slice(start).map(v => old.delete(v) ? Buffer.byteLength(v) : 0))) };
}

export async function measure({ session, manager, frames, sizes, fact, decisions, result, call, text, tool, respond }) {
  const count = scenarios[mode];
  const loop = mode === "loop" || mode === "pinned";
  let n = 0;
  const sample = () => call("sample", `sample-${++n}`, { n });
  if (loop) {
    respond(() => n < count ? sample() : null);
    await session.prompt("Collect samples.");
  } else {
    for (let i = 0; i < count; i++) {
      respond(() => n === i ? sample() : i === 1 ? text("Deploy now?") : null);
      await session.prompt(decisions[i] ?? `Collect sample ${i + 1}.`);
    }
  }
  assert.equal(frames.length, loop ? count + 1 : 2 * count);
  assert.equal(new Set(prefixes).size, 1, "system or schema prefix changed");
  const events = manager.getBranch().filter(e => e.customType === "pi-fold-context-event").map(e => e.data);
  const commits = events.filter(e => e.kind === "context.commit");
  const applied = commits.filter(e => !e.deferred);
  if (mode === "pinned" && arm !== "raw") {
    assert(events.some(e => e.kind === "context.pin" && e.protected_refs_after === 16));
  }
  if (arm === "settings") {
    for (const e of applied) assert.equal(e.target_occupancy_share * e.budget_tokens, 24000);
  }
  if (arm === "settings" || arm === "working") {
    if (mode === "pinned") assert(commits.some(e => e.deferred));
    else assert(applied.length > 0);
  }
  const has = (frame, k) => tool(frame, `sample-${k}`)?.content[0].text === result(k);
  const cuts = [];
  let repeated = 0;
  let earliest = Infinity;
  let tail = 0;
  let minTail = Infinity;
  let previous = [];
  for (const [i, frame] of frames.entries()) {
    const latest = loop ? i : Math.ceil(i / 2);
    const visible = Array.from({ length: latest }, (_, j) => j + 1).filter(k => has(frame, k));
    tail = visible.length;
    if (mode === "pinned") assert.equal(tail, latest);
    if (latest) assert(tail > 0, `frame ${i + 1}: newest evidence lost`);
    assert.deepEqual(visible, Array.from({ length: tail }, (_, j) => latest - tail + j + 1));
    const raw = work(frame);
    assert(raw >= 3000 * tail && raw <= 3100 * tail, "working-set counter disagrees with exact results");
    const change = rewrite(frames[i - 1] ?? [], frame);
    if (change) {
      repeated += change.repeated;
      earliest = Math.min(earliest, change.first);
    }
    if (previous.some(k => !visible.includes(k))) {
      assert(change);
      minTail = Math.min(minTail, tail);
      cuts.push({ frame: i + 1, ...change, before: tokens(sizes[i - 1]), input: tokens(sizes[i]), work: raw, tail });
    }
    previous = visible;
  }
  assert.equal(cuts.length, applied.length, "commit without visible sample removal or vice versa");
  if (cuts.length) assert(!JSON.stringify(frames[cuts[0].frame - 1]).includes(fact));
  const final = JSON.stringify(frames.at(-1));
  if (arm === "progressive") {
    assert(cuts.length >= 2 && applied.every(event => event.trigger === "progressive"));
    assert(cuts.every(cut => cut.work >= settings().progressive.retainTokens));
    for (const frame of frames.slice(4)) assertDialogue(frame, decisions);
  }
  const input = sizes.map(tokens);
  assert(Math.max(...input) < windowSize * (mode === "loop" ? 0.8 : 1));
  const report = { arm, count, peak: Math.max(...input), cumulative: sum(input), earliest, repeated, cuts,
    staged: sum(events.filter(e => e.kind === "context.frontier").map(e => e.cut ?? 0)),
    applied: applied.map(e => [e.trigger, e.pending_marks, e.applied_marks]),
    deferred: commits.filter(e => e.deferred).map(e => e.reason),
    minTail, tail, finalWork: work(frames.at(-1)), factVisible: final.includes(fact),
    dialogue: loop ? null : decisions.map(s => final.includes(s)),
  };
  if (arm === "raw") {
    assert(report.factVisible && tail === count);
    return report;
  }
  // Keep the diagnostic reads outside the matched workload.
  let reads = 0;
  async function read(args) {
    const id = `read-${++reads}`;
    const start = frames.length;
    respond(() => frames.length === start + 1 ? call("fold", id, args) : null);
    await session.prompt("Continue.");
    assert.equal(frames.length, start + 2);
    const response = tool(frames.at(-1), id);
    assert.equal(response.isError, false);
    return JSON.parse(response.content[0].text);
  }
  const { hits } = await read({ action: "search", query: "umbriel" });
  assert.equal(hits.length, 1);
  assert(!hits[0].excerpt.includes(fact));
  let next = { action: "peek", id: hits[0].id, chars: 4096 };
  let full = "";
  while (next) {
    assert(reads <= 3);
    const page = await read(next);
    full += page.items[0].text;
    next = page.next;
  }
  assert(full === result(1));
  const miss = await read({ action: "search", query: "observation" });
  assert.deepEqual(miss.hits, []);
  return { ...report, reads, diagnosticInput: sum(sizes.slice(input.length).map(tokens)) };
}

function run(scenario, variant) {
  const root = mkdtempSync(join(tmpdir(), "fold-cuts-"));
  try {
    const modules = resolve(process.env.FOLD_SDK_MODULES || "node_modules");
    const version = JSON.parse(readFileSync(join(modules, "@earendil-works/pi-coding-agent/package.json"))).version;
    assert.equal(version, "1.5.2");
    symlinkSync(modules, join(root, "node_modules"), "dir");
    cpSync("extensions", join(root, "extensions"), { recursive: true });
    instrument(root, scenario, variant);
    for (const name of ["recovery.mjs", "working-set.mjs", "progressive.mjs"]) cpSync(join("tests", name), join(root, name));
    const cwd = mkdirSync(join(root, "home"), { recursive: true });
    if (variant === "settings" || variant === "progressive") {
      const budget = scenario === "pinned" ? 240000 - 16384 : 144000;
      const dir = join(cwd, ".config/pi-fold");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "settings.json"), JSON.stringify(variant === "progressive" ? settings() : { thresholds: {
        maxTarget: 48000 / budget, minTarget: 24000 / budget, consolidateAfter: 10, minFoldChars: 8000,
      } }));
    }
    const child = spawnSync(process.execPath, [join(root, "recovery.mjs"), scenario, "compare", variant], {
      cwd, encoding: "utf8", timeout: 120_000,
      env: { HOME: cwd, PI_CODING_AGENT_DIR: cwd, PATH: "", TMPDIR: cwd },
    });
    assert.equal(child.status, 0, `${scenario}/${variant}: ${child.error ?? child.signal ?? ""}\n${child.stderr}`);
    console.log(JSON.stringify({ version, ...JSON.parse(child.stdout) }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (mode === "progressive") {
    for (const scenario of ["requests", "history"]) run(scenario, "progressive");
  } else {
    for (const scenario of ["pinned", "loop", "requests", "history"]) {
      if (scenario !== "history") run(scenario, "raw");
      for (const variant of ["stock", "settings", "working"]) run(scenario, variant);
    }
  }
}
