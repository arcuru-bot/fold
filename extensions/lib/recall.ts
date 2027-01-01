import { denseOwnArrayValues, isPlainRecord, ownDataProperty as own, sha256Value, stableStringify } from "../json.ts";
import { isContextTool } from "./policy.ts";

type Session = { getBranch(): readonly unknown[]; getSessionId(): string };
type Source = { entryId: string; role: string; text: string };
type Read = { id: string; through?: string; offset?: number; chars?: number };

// Never use a caller-provided id as getBranch(fromId): that selects another leaf.
// Fold markers, native summaries and clips are views, not the source of this read.
function branch(manager: Session) {
  const sessionId = manager.getSessionId();
  if (typeof sessionId !== "string" || !sessionId) throw new Error("Missing session identity");
  return { sessionId, entries: manager.getBranch() };
}

// Unlike peek, do not serialize unknown blocks or extra message fields. Only tool
// arguments are application JSON. A recall call can share a turn with ordinary work.
function source(entry: unknown, tool: string): Source | null {
  if (own(entry, "type") !== "message") return null;
  const entryId = own(entry, "id");
  if (typeof entryId !== "string" || !/^[\w-]{1,128}$/.test(entryId)) return null;
  const message = own(entry, "message");
  const role = own(message, "role");
  if (role !== "user" && role !== "assistant" && role !== "toolResult") return null;
  const ordinary = (name: unknown) => typeof name === "string" && name.length > 0 &&
    !isContextTool(name) && name !== tool;
  if (role === "toolResult" && !ordinary(own(message, "toolName"))) return null;
  const content = own(message, "content");
  const parts: string[] = [];
  for (const block of typeof content === "string" ? [content] : denseOwnArrayValues(content) ?? []) {
    const type = own(block, "type");
    const text = typeof block === "string" ? block : type === "text" ? own(block, "text") : undefined;
    if (typeof text === "string") parts.push(text);
    if (role === "assistant" && type === "toolCall") {
      const name = own(block, "name");
      const args = own(block, "arguments");
      if (!ordinary(name) || !isPlainRecord(args)) continue;
      try {
        parts.push(`[tool call: ${name}]\n${stableStringify(args)}`);
      } catch { /* Malformed arguments are not persisted JSON. Keep adjacent text. */ }
    }
  }
  const text = parts.join("\n\n");
  return text ? { entryId, role, text } : null;
}

function reference(sessionId: string, item: Source) {
  return `${item.entryId}:${sha256Value([sessionId, item.entryId, item.role, item.text])}`;
}

function integer(value: unknown, min: number, max: number): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError("Invalid history bound");
  }
}

// UTF-16 offsets, but only between code points. An excerpt or next page must
// never turn half of an astral character into a replacement character.
function boundary(text: string, index: number) {
  return (text.codePointAt(index - 1) ?? 0) > 0xffff ? index - 1 : index;
}

export function searchHistory(manager: Session, { query, limit = 5 }: { query: string; limit?: number }, tool = "fold") {
  integer(limit, 1, 20);
  if (typeof query !== "string" || query.length > 160 || !query.trim()) throw new Error("Invalid history query");
  const terms = new Map(query.trim().split(/\s+/u).map(word => [word.toLowerCase(), word]));
  integer(terms.size, 1, 8);
  // Literal matching on the original string keeps indices correct even where
  // Unicode case conversion would change the length of the haystack.
  const patterns = Array.from(terms.values(), term => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"));
  const { sessionId, entries } = branch(manager);
  const hits: { id: string; order: number; role: string; score: number; offset: number; excerpt: string }[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = source(entries[i], tool);
    if (!item) continue;
    let score = 0;
    let first = Infinity;
    for (const pattern of patterns) {
      const match = pattern.exec(item.text);
      if (match) {
        score++;
        first = Math.min(first, match.index);
      }
    }
    if (!score || (hits.length === limit && score <= hits[limit - 1].score)) continue;
    const offset = boundary(item.text, Math.max(0, first - 48));
    const excerpt = item.text.slice(offset, boundary(item.text, offset + 240));
    hits.push({ id: reference(sessionId, item), order: i, role: item.role, score, offset, excerpt });
    hits.sort((a, b) => b.score - a.score);
    if (hits.length > limit) hits.pop();
    if (hits.length === limit && hits[limit - 1].score === patterns.length) break;
  }
  return hits;
}

// Fold and clip views use the same continuation units as original messages.
export function pageView(text: string, { id, offset = 0, chars = 4096 }: Read) {
  integer(chars, 2, 16384);
  integer(offset, 0, Math.max(0, text.length - 1));
  if (boundary(text, offset) !== offset) throw new Error("Invalid history offset");
  const stop = boundary(text, Math.min(text.length, offset + chars));
  return {
    id, offset, source: text.slice(offset, stop), truncated: stop < text.length,
    next: stop < text.length ? { action: "peek", id, offset: stop, chars } : null,
  };
}

export function readHistory(manager: Session, { id, through, offset = 0, chars = 4096 }: Read, tool = "fold") {
  integer(chars, 2, 16384);
  integer(offset, 0, Number.MAX_SAFE_INTEGER);
  const { sessionId, entries } = branch(manager);
  function resolve(ref: string) {
    if (typeof ref === "string" && /^[\w-]{1,128}:[a-f0-9]{64}$/.test(ref)) {
      const entryId = ref.split(":")[0];
      const index = entries.findIndex(entry => own(entry, "id") === entryId);
      const item = source(entries[index], tool);
      if (item && reference(sessionId, item) === ref) return { index, item, ref };
    }
    throw new Error("Unknown or stale history reference");
  }
  const start = resolve(id);
  const end = through === undefined ? start : resolve(through);
  if (end.index < start.index) throw new Error("Reversed history range");
  const items: { id: string; role: string; offset: number; text: string }[] = [];
  let remaining = chars;
  for (let i = start.index; i <= end.index; i++) {
    const endpoint = i === start.index ? start : i === end.index ? end : null;
    const item = endpoint?.item ?? source(entries[i], tool);
    if (!item) continue;
    const key = endpoint?.ref ?? reference(sessionId, item);
    if (offset >= item.text.length || boundary(item.text, offset) !== offset) throw new Error("Invalid history offset");
    const stop = boundary(item.text, Math.min(item.text.length, offset + remaining));
    if (stop === offset || items.length === 20) return { items, next: { id: key, through, offset, chars } };
    items.push({ id: key, role: item.role, offset, text: item.text.slice(offset, stop) });
    if (stop < item.text.length) return { items, next: { id: key, through, offset: stop, chars } };
    remaining -= stop - offset;
    offset = 0;
  }
  return { items, next: null };
}
