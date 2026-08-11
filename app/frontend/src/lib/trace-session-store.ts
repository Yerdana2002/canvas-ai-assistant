import type { TracePayload } from "@/types/chat";

/** Traces for turns taken in this browser session, keyed by conversation.
 *
 * WHY THIS EXISTS AT ALL. A trace is deliberately not written into
 * messages.content (see ChatResponse.trace in schemas/chat.py): everything in
 * that column is replayed to the model as history, so a trace living there
 * would be paid for in tokens on every later turn, forever, to render a
 * drawing. It therefore arrives once, on the response, and nowhere else.
 *
 * That is fine until the transcript is rebuilt from the server, which happens
 * on the very first turn of a new chat: the reply creates the conversation,
 * the page adopts the new id, and ChatWindow rehydrates from
 * GET /chat/conversations/:id. The rebuilt reply is textually identical and
 * carries no trace, so the graph vanished a moment after it appeared — and
 * because the words were unchanged, it looked like the feature had simply
 * never run. Every attempt to test it by hand started a new chat, so every
 * attempt hit this.
 *
 * Module-level rather than component state on purpose: ChatWindow is
 * key-remounted by InstructorAssistantPage on a course sync, a tab select and
 * a new conversation, so anything held inside it is not what survives a
 * rebuild. Scope is one page load; a full reload drops it, which is honest —
 * the durable version is a message_traces table, and that is worth building
 * once the feature has earned it rather than before.
 */

export interface RememberedTrace {
  /** Absent when the turn was recorded but had no shape worth drawing. */
  trace?: TracePayload;
  /** Graphical was on for this turn — drives the "nothing to draw" note, which
   * has to survive a rebuild too or the toggle looks broken all over again. */
  requested: boolean;
}

const byConversation = new Map<number, RememberedTrace>();

/** One trace per conversation: the latest turn's. The panel hangs off a single
 * message, and re-attaching an older turn's graph to the newest reply would be
 * a lie about what the assistant just did. */
export function rememberTurnTrace(
  conversationId: number | undefined,
  entry: RememberedTrace,
): void {
  if (conversationId === undefined) {
    return;
  }
  if (!entry.requested && !entry.trace) {
    byConversation.delete(conversationId);
    return;
  }
  byConversation.set(conversationId, entry);
}

export function recallTurnTrace(
  conversationId: number | undefined,
): RememberedTrace | undefined {
  return conversationId === undefined
    ? undefined
    : byConversation.get(conversationId);
}

/** Test seam. Nothing in the app clears this: the map holds at most one small
 * payload per conversation touched in one page load. */
export function forgetTurnTraces(): void {
  byConversation.clear();
}
