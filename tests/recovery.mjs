// Child of gate 197. Each invocation gets a clean environment and SDK, with
// only the synthetic profile shared across the process restart.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";

const [, , mode, phase, extension] = process.argv;
const comparison = ["compare", "sweep", "resume"].includes(phase) ? await import("./working-set.mjs") : null;
const progressive = mode?.startsWith("progressive") ? await import("./progressive.mjs") : null;
const raw = comparison && extension === "raw";
const legacy = extension === "legacy";
const toolName = legacy ? "pi_fold_context" : "fold";
const cwd = process.cwd();
assert(process.env.HOME === cwd && process.env.PI_CODING_AGENT_DIR === cwd && process.env.PATH === "",
  "Run via GATES=197 npm test");
let networkAttempts = 0;
globalThis.fetch = Socket.prototype.connect = () => {
  networkAttempts++;
  throw new Error("Network forbidden");
};
const sdk = await import("@earendil-works/pi-coding-agent");
const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai/compat");
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const context = await jiti.import("./extensions/active-context.ts");
const { searchHistory } = await jiti.import("./extensions/lib/recall.ts");

const fact = "latch=73🪐";
const sibling = "umbriel other-branch=91";
const decisions = ["Release to blue.", "Correction: release to green instead.", "No."];
// Keep the fact outside the search excerpt, and both outside the brief.
const baseResult = n => `sample ${n}\n${"r".repeat(3000)}${n === 1 ? "\numbriel\n" : ""}` +
  `${"r".repeat(3000)}${n === 1 ? `\n${fact}\n` : ""}${"s".repeat(6000)}\nend ${n}`;
const result = n => mode === "variable" ? baseResult(n) + '"🪐'.repeat([0, 500, 2300, 1200][(n - 1) % 4]) :
  progressive ? progressive.sampleResult(mode, baseResult, n) : baseResult(n);
const call = (name, id, args) => ({ type: "toolCall", name, id, arguments: args });
const text = value => ({ type: "text", text: value });
const saved = phase === "recover" || phase === "resume" ? JSON.parse(readFileSync("restart.json")) : null;
const manager = saved ? sdk.SessionManager.open(saved.file, cwd) : sdk.SessionManager.create(cwd, cwd);
const projection = progressive?.probe(manager);
const foldState = () => context.materializeActiveContextState(manager.getBranch(), manager.getSessionId());
const cuts = () => manager.getBranch().filter(e => e.customType === "pi-fold-context-event" &&
  e.data.kind === "context.commit" && e.data.deferred === false);

// Same stream boundary as gate 176. The catalog supplies a descriptor only;
// use a small window and synthetic usage, not a real tokenizer or API.
const modelRuntime = await sdk.ModelRuntime.create({
  authPath: join(cwd, "auth.json"), modelsPath: null, modelsStorePath: join(cwd, "models-store.json"),
  allowModelNetwork: false, refreshOnCreate: false,
});
const model = { ...modelRuntime.getModel("openai", "gpt-4o"),
  contextWindow: comparison?.windowSize ?? progressive?.windowSize(mode) ?? 48_000 };
await modelRuntime.setRuntimeApiKey(model.provider, "offline-fixture");
const settingsManager = sdk.SettingsManager.inMemory({
  compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: { mode: "off" },
});
const resourceLoader = new sdk.DefaultResourceLoader({
  cwd, agentDir: cwd, settingsManager, noExtensions: true, noSkills: true,
  noPromptTemplates: true, noThemes: true, noContextFiles: true,
  additionalExtensionPaths: raw ? [] : [join(import.meta.dirname, comparison ? "extensions" : extension, "index.js")],
  extensionFactories: [pi => pi.registerTool({
    name: "sample", label: "Sample", description: "Return synthetic evidence.",
    parameters: { type: "object", properties: { n: { type: "integer" },
      ...(progressive ? { pad: { type: "string" } } : {}) }, required: ["n"] },
    async execute(id, { n }) { return { content: [text(result(n))], details: {} }; },
  })],
});
await resourceLoader.reload();
assert.deepEqual(resourceLoader.getExtensions().errors, []);
const frames = [];
const sizes = [];
const cutFrames = [];
let reply;
function assistant(block) {
  const input = Math.ceil((sizes.at(-1) ?? 0) / 4);
  return {
    role: "assistant", content: [block], stopReason: block.type === "toolCall" ? "toolUse" : "stop",
    provider: model.provider, model: model.id, api: model.api, timestamp: Date.now(),
    usage: { input, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: input + 1,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
}
modelRuntime.streamSimple = (_, wire) => {
  if (!progressive && !saved && cuts().length > cutFrames.length) cutFrames.push(frames.length);
  frames.push(structuredClone(wire.messages));
  sizes.push(projection ? projection.capture(wire) :
    comparison ? comparison.inputBytes(wire) : Buffer.byteLength(JSON.stringify(wire.messages)));
  const message = assistant(reply() ?? text("Done."));
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: "start", partial: message });
    stream.push({ type: "done", reason: message.stopReason, message });
    stream.end();
  });
  return stream;
};
if (mode === "progressive-clip") {
  // Seed the same on-branch state a previous clipping epoch could leave.
  const { makeStateCheckpoint } = await jiti.import("./extensions/lib/persistence.ts");
  const { ACTIVE_CONTEXT_STATE_ENTRY } = await jiti.import("./extensions/lib/policy.ts");
  manager.appendMessage({ role: "user", content: "Historical clipped batch.", timestamp: Date.now() });
  const blocks = [call("sample", "clip-first", { n: 2 }), call("sample", "clip-peer", { n: 1 })];
  manager.appendMessage({ ...assistant(blocks[0]), content: blocks });
  const entryId = manager.appendMessage({ role: "toolResult", toolName: "sample", toolCallId: "clip-first",
    content: [text(result(2))], isError: false, timestamp: Date.now() });
  manager.appendMessage({ role: "toolResult", toolName: "sample", toolCallId: "clip-peer",
    content: [text(result(1))], isError: false, timestamp: Date.now() });
  manager.appendMessage(assistant(text("Historical batch completed.")));
  const sessionId = manager.getSessionId();
  const state = context.parseActiveContextState({ ...context.emptyActiveContextState(sessionId), revision: 1,
    clips: [{ callId: "clip-first", entryId }] }, sessionId);
  manager.appendCustomEntry(ACTIVE_CONTEXT_STATE_ENTRY, makeStateCheckpoint(state));
  assert.deepEqual(foldState().clips, state.clips);
}
const { session } = await sdk.createAgentSession({ cwd, agentDir: cwd, modelRuntime, model,
  thinkingLevel: "off", sessionManager: manager, settingsManager, resourceLoader, tools: raw ? ["sample"] : ["sample", toolName] });
const errors = [];
const tool = (frame, id) => frame.find(message => message.role === "toolResult" && message.toolCallId === id);
function checkPairs(frame, index) {
  const pending = new Map();
  for (const message of frame) {
    if (message.role === "toolResult") {
      assert.equal(pending.get(message.toolCallId), message.toolName, `frame ${index}: orphan ${message.toolCallId}`);
      pending.delete(message.toolCallId);
    } else {
      assert.equal(pending.size, 0, `frame ${index}: missing ${[...pending.keys()]}`);
      if (message.role === "assistant") {
        for (const block of message.content) if (block.type === "toolCall") pending.set(block.id, block.name);
      }
    }
  }
  assert.equal(pending.size, 0, `frame ${index}: missing final ${[...pending.keys()]}`);
  assert(!JSON.stringify(frame).includes(sibling), `frame ${index}: sibling leaked`);
}

// Leave a genuine, addressable sibling in the same file before continuing
// on the original branch. Neither search nor a known id may cross branches.
function leaveSibling() {
  const leaf = manager.getLeafId();
  manager.appendMessage({ role: "user", content: sibling, timestamp: Date.now() });
  const [other] = searchHistory(manager, { query: "other-branch" });
  manager.branch(leaf);
  return other.id;
}

async function record() {
  let n = 0;
  const sample = () => call("sample", `sample-${++n}`, { n });
  if (mode === "loop") {
    reply = () => n < 40 && cuts().length < 2 ? sample() : null;
    await session.prompt("Collect samples.");
  } else {
    for (let i = 0; i < 40 && cuts().length < 2; i++) {
      reply = () => n === i ? sample() : i === 1 ? text("Deploy now?") : null;
      await session.prompt(decisions[i] ?? `Collect sample ${i + 1}.`);
    }
  }
  assert.equal(cuts().length, 2, "expected two applied automatic commits");
  assert.equal(cutFrames.length, 2);
  assert.equal(frames.length, mode === "loop" ? n + 1 : 2 * n);
  assert(tool(frames[1], "sample-1")?.content[0].text === result(1), "initial evidence missing");
  for (const i of cutFrames) {
    const latest = mode === "loop" ? i : Math.ceil(i / 2);
    assert(sizes[i] < sizes[i - 1], `frame ${i}: commit did not shrink the wire`);
    assert(!JSON.stringify(frames[i]).includes(fact), `frame ${i}: early fact still visible`);
    assert(tool(frames[i], `sample-${latest}`)?.content[0].text === result(latest), `frame ${i}: fresh sample lost`);
  }
  assert(tool(frames.at(-1), `sample-${n}`)?.content[0].text === result(n), "fresh sample lost");

  // Resume with a historical tool pair that predates the read-only tool name.
  const other = leaveSibling();
  manager.appendMessage(assistant(call("pi_fold_context", "legacy", { action: "peek", id: "old" })));
  manager.appendMessage({ role: "toolResult", toolName: "pi_fold_context", toolCallId: "legacy",
    content: [text("obsolete-payload")], details: { ephemeral: "one read" }, isError: false, timestamp: Date.now() });
  manager.appendMessage(assistant(text("Read.")));
  writeFileSync("restart.json", JSON.stringify({ file: manager.getSessionFile(), other, n }));
  return { samples: n, cuts: cutFrames.map(i => ({ frame: i + 1, before: sizes[i - 1], after: sizes[i] })) };
}

async function recover(start = 0, newest = saved.n) {
  const entries = manager.getBranch();
  const state = context.materializeActiveContextState(entries, manager.getSessionId());
  const early = entries.find(e => e.message?.toolCallId === "sample-1");
  assert(state && early, "restart lost the fold state or the first result");
  assert(manager.getEntries().some(e => e.message?.content === sibling), "missing negative control");
  if (comparison) {
    assert.equal(cuts().length, saved.commits);
    if (saved.commits) assert(state.folds.some(f => context.flattenFoldRefs(f, state).some(r => r.entryId === early.id)));
  } else if (progressive) {
    assert(state.folds.some(f => context.flattenFoldRefs(f, state).some(r => r.entryId === early.id)),
      "first result must be inside a chapter after restart");
  } else {
    assert.equal(cuts().length, 2);
    const child = state.folds.find(f => f.parentId && context.flattenFoldRefs(f, state).some(r => r.entryId === early.id));
    assert(child && state.folds.some(f => f.id === child.parentId), "first result must be nested after restart");
  }
  let reads = 0;
  async function invoke(args, denied = false) {
    const id = `read-${++reads}`;
    const start = frames.length;
    reply = () => frames.length === start + 1 ? call("fold", id, args) : null;
    await session.prompt("Continue.");
    assert.equal(frames.length, start + 2, `${id}: missing provider return`);
    const response = tool(frames.at(-1), id);
    assert(response, `${id}: missing ${args.action} result`);
    const payload = response.content[0].text;
    assert.equal(response.isError, denied, `${id} ${args.action}: ${payload.slice(0, 160)}`);
    if (denied) return payload;
    const data = JSON.parse(payload);
    if (data.items) {
      const units = data.items.reduce((total, item) => total + item.text.length, 0);
      assert(data.items.length <= 20 && units <= args.chars, `${id}: ${units} text units in ${data.items.length} items`);
    }
    return data;
  }
  const { hits } = await invoke({ action: "search", query: "umbriel" });
  const first = frames[start];
  const hidden = !comparison || saved.commits > 0;
  if (hidden) assert(!JSON.stringify(first).includes(fact), "fact already visible on restart");
  assert(tool(first, `sample-${newest}`)?.content[0].text === result(newest), "fresh sample lost on restart");
  if (!progressive && !comparison) {
    assert.match(tool(first, "legacy").content[0].text, /Ephemeral peek consumed/);
    assert(!JSON.stringify(first).includes("obsolete-payload"));
  }
  assert.equal(hits.length, 1);
  const [hit] = hits;
  assert.equal(hit.role, "toolResult");
  assert(hit.excerpt.length <= 240 && hit.excerpt.includes("umbriel"));
  if (hidden) assert(!JSON.stringify(frames[start + 1]).includes(fact), "search exposed evidence beyond the excerpt");
  const expected = result(1);
  let next = { action: "peek", id: hit.id, chars: 4096 };
  let full = "";
  while (next) {
    assert(reads <= 3 && full.length < expected.length, "peek did not terminate within three pages");
    const page = await invoke(next);
    assert.equal(page.items.length, 1);
    const [item] = page.items;
    assert.equal(item.id, hit.id);
    assert.equal(item.offset, full.length);
    assert(item.text.length > 0 && item.text.length <= 4096);
    assert(expected.startsWith(item.text, item.offset), `incorrect page at offset ${item.offset}`);
    full += item.text;
    next = page.next;
  }
  assert(full === expected, `reconstructed ${full.length} units, expected ${expected.length}`);
  if (["requests", "history", "progressive-dialogue"].includes(mode)) {
    const { hits: [correction, original] } = await invoke({ action: "search", query: "release" });
    const { hits: [refusal] } = await invoke({ action: "search", query: "No." });
    assert(original.order < correction.order && correction.order < refusal.order);
    const dialogue = [];
    next = { action: "range", id: original.id, through: refusal.id, chars: 16384 };
    while (next) {
      assert(reads < 12, "range did not terminate");
      const page = await invoke(next);
      for (const item of page.items) {
        if (item.role === "user" || item.text === "Deploy now?") dialogue.push([item.role, item.text]);
      }
      next = page.next;
    }
    const intervening = progressive ? Array.from({ length: 5 }, (_, i) => ["user", `Collect sample ${i + 2}.`]) : [];
    assert.deepEqual(dialogue, [["user", decisions[0]], ...intervening, ["user", decisions[1]],
      ["assistant", "Deploy now?"], ["user", decisions[2]]]);
  }
  assert.match(await invoke({ action: "peek", id: saved.other }, true), /stale history reference/);
  // Low-band controls can commit again during diagnostic reads. A consumed
  // pair may disappear together only if it was itself folded.
  const diagnostics = comparison ? cuts().slice(saved.commits).map(e => e.data.trigger) : [];
  const foldedCalls = new Set();
  if (diagnostics.length && ["settings", "working"].includes(extension)) {
    const after = foldState();
    const ids = new Set(after.folds.flatMap(f => context.flattenFoldRefs(f, after).map(r => r.entryId)));
    for (const entry of manager.getBranch()) {
      if (ids.has(entry.id) && entry.message?.role === "toolResult") foldedCalls.add(entry.message.toolCallId);
    }
  }
  for (let i = 1; i < reads; i++) {
    for (const frame of frames.slice(start + i * 2)) {
      const consumed = tool(frame, `read-${i}`);
      if (!consumed && foldedCalls.has(`read-${i}`)) continue;
      assert.match(consumed?.content[0].text, /Ephemeral peek consumed/, `read-${i}`);
      assert(JSON.stringify(consumed).length < 512, `read-${i}: payload retained behind placeholder`);
    }
  }
  return { folds: state.folds.length, reads, recoveredUnits: full.length,
    ...(comparison ? { diagnostics, newestFolded: foldedCalls.has(`sample-${newest}`) } : {}) };
}

async function runProgressive() {
  const { checkpoint, newest, ...report } = await progressive.run({
    mode, session, manager, frames, sizes, projection, saved, result, call, text, decisions, leaveSibling, foldState,
    respond(fn) { reply = fn; },
    chapterSources() {
      const entries = manager.getBranch();
      const byId = new Map(entries.map(entry => [entry.id, entry.message]));
      const state = foldState();
      return new Map(state.folds.filter(fold => fold.kind === "chapter" && !fold.parentId)
        .map(fold => [fold.id, context.flattenFoldRefs(fold, state).map(ref => byId.get(ref.entryId))]));
    },
  });
  if (!saved || mode === "progressive-live") return report;
  const start = frames.length;
  const recall = await recover(start, newest);
  for (let i = start; i < frames.length; i++) {
    assert.equal(projection.prefix(i, checkpoint.length), checkpoint.bytes, "recall changed the immutable prefix");
  }
  return { ...report, ...recall };
}

try {
  await session.bindExtensions({ onError: error => errors.push(error),
    ...(["progressive-held", "progressive-gap", "progressive-clip", "progressive-live"].includes(mode)
      ? { uiContext: progressive.editorUi(manager, mode, foldState) } : {}) });
  assert.equal(session.getActiveToolNames().includes(toolName), !raw, toolName);
  assert(!session.getActiveToolNames().includes(legacy ? "fold" : "pi_fold_context"));
  const report = comparison ? await comparison.measure({ session, manager, frames, sizes, fact, decisions, result, call, text, tool,
    cutFrames, saved, recover, leaveSibling,
    respond(fn) { reply = fn; } }) : progressive ? await runProgressive() : saved ? await recover() : await record();
  frames.forEach(checkPairs);
  assert.deepEqual(errors, []);
  assert.equal(networkAttempts, 0);
  console.log(JSON.stringify({ mode, phase, frames: frames.length, peakBytes: Math.max(...sizes), ...report }));
} catch (error) {
  console.error({ sizes, cutFrames, errors, lastError: session.agent.state.messages.at(-1)?.errorMessage });
  throw error;
} finally {
  session.dispose();
}
