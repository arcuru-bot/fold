import { ownDataProperty as own } from "../json.ts";
import { contentText } from "./canonical.ts";
import { foldStoredSpan, renderHistoryText } from "./folding.ts";
import { flattenFoldRefs } from "./persistence.ts";
import type { ActiveContextState } from "./policy.ts";
import { pageView, readHistory, searchHistory } from "./recall.ts";
import { readAction } from "./tool-surface.ts";

// Only this adapter handles model arguments. No dispatch to editor operations,
// even for a malformed call or for a transcript recorded by an older version.
export function recallToolResult(
  params: Record<string, unknown>,
  manager: { getBranch(): Record<string, unknown>[]; getSessionId(): string },
  state: ActiveContextState | null,
  tool: string,
) {
  const action = readAction(params);
  if (action === "search") {
    const query = own(params, "query");
    if (typeof query !== "string") throw new Error("search requires query");
    const matches = searchHistory(manager, { query, limit: 6 }, tool);
    return {
      hits: matches.slice(0, 5),
      ...(matches.length > 5 ? { omitted: "More matches; narrow the query." } : {}),
      hint: matches.length ? "Excerpts only. Peek by id or range from lower order id through higher order id."
        : "No matches. Try another term.",
    };
  }
  const sessionId = manager.getSessionId();
  if (action === "status") {
    if (!state || state.sessionId !== sessionId) return { available: false, hint: "Search by query." };
    return {
      folds: state.folds.length, clips: state.clips?.length ?? 0, expanded: state.expanded.length,
      hint: "Search by query or peek a marker id.",
    };
  }
  const id = own(params, "id");
  if (typeof id !== "string" || !id || id.length > 512) throw new Error(`${action} requires id`);
  const through = own(params, "through");
  if (action === "range" && typeof through !== "string") throw new Error("range requires through");
  const page = { id, chars: own(params, "chars") as number | undefined, offset: own(params, "offset") as number | undefined };
  if (action === "range" || /^[\w-]{1,128}:[a-f0-9]{64}$/.test(id)) {
    const { items, next } = readHistory(manager, { ...page, through: through as string | undefined }, tool);
    return { items, next: next && { action, id: next.id, offset: next.offset, chars: next.chars,
      ...(next.through ? { through: next.through } : {}) } };
  }

  // Do not use the cached snapshot or getEntries(): both can include siblings.
  if (!state || state.sessionId !== sessionId) throw new Error("No current fold state; search by query");
  const entries = manager.getBranch();
  const fold = state.folds.find(item => item.id === id);
  if (fold) {
    // A collapsed child renders as a brief. Check its ancestry too, not just
    // the raw messages that foldStoredSpan verifies by digest at this level.
    const active = new Set(entries.map(entry => entry.id));
    if (flattenFoldRefs(fold, state).some(ref => !active.has(ref.entryId))) throw new Error("Off-branch fold");
    const messages = foldStoredSpan({ foldId: id, state, entries, sessionId });
    const { text, omittedThinkingBlocks } = renderHistoryText(messages);
    return { ...pageView(text, page), omittedThinkingBlocks, sourceSha256: fold.sourceSha256 };
  }
  const clip = state.clips?.find(item => item.entryId === id || item.callId === id);
  if (clip) {
    const message = entries.find(entry => entry.type === "message" && entry.id === clip.entryId)?.message;
    if (own(message, "role") === "toolResult" && own(message, "toolCallId") === clip.callId) {
      return pageView(contentText(message), { ...page, id: clip.entryId });
    }
  }
  throw new Error("Unknown fold or clip on this branch; search by query");
}
