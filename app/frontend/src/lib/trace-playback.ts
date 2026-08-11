import type { TracePayload } from "@/types/chat";

/** Turning a finished trace into something worth watching.
 *
 * Pure on purpose — no timers, no React, no DOM. The overlay owns "when";
 * this owns "for how long", so the pacing can be reasoned about and tested
 * without waiting fifteen real seconds for an assertion.
 *
 * THE TRICK THIS EXISTS TO PLAY. The turn is already over before the first
 * frame is drawn: the reply, the trace and the timings all arrive in one
 * response. Replaying after the fact rather than streaming live is what makes
 * the animation watchable — it knows its own ending, so it can budget the time
 * it has instead of stalling on a step that turned out to be slow, or racing
 * through six nodes because the whole turn took 800ms.
 *
 * The instructor traded latency for this deliberately: a turn that answers in
 * three seconds is held to roughly thirteen, and fifteen is the ceiling. That
 * only buys goodwill while the wait is honest, which is why the warm-up copy
 * below claims nothing about their data.
 */

/** Floor for the warm-up, before any node is drawn.
 *
 * The response usually lands inside this window; it is held back until the
 * floor passes so the animation never starts mid-sentence and then has nothing
 * to show. */
export const MIN_WARM_UP_MS = 5000;

/** How long each warm-up line holds before the next. */
export const WARM_UP_LINE_MS = 1500;

/** What the graph gets, once the warm-up has had its floor. Warm-up plus this
 * is the ~13s the instructor signed up for. */
export const TARGET_PLAYBACK_MS = 7500;

/** Nothing on screen for less than this reads as a flicker... */
const MIN_HOLD_MS = 650;
/** ...and nothing holds longer than this, however long the step really took.
 * A 9-second Canvas call is a fact about the network, not a beat worth
 * watching. */
const MAX_HOLD_MS = 1900;

/** Added to every node on top of its weighted share.
 *
 * The first cut was paced to fit the budget and read as too fast to actually
 * follow — the bubbles were legible but there was no time to think about one
 * before the next arrived. A flat addition rather than a bigger budget on
 * purpose: it lengthens the short beats, which were the unreadable ones,
 * without stretching a slow Canvas read into a stall. */
const PER_NODE_BONUS_MS = 750;

/** Even with the bonus, playback stops growing here. A 60-node chain would
 * otherwise run for the better part of a minute. */
export const MAX_PLAYBACK_MS = 14000;

/** Shown while there is genuinely nothing to report yet.
 *
 * Every line is either true of every turn or vague enough to be honest. None
 * of them mention a course, a student, an assignment or a count — inventing
 * "Found 12 submissions" to fill four seconds would be a far worse lie than
 * the padding itself, and the instructor said so when they asked for this. */
export const WARM_UP_LINES: readonly string[] = [
  "Reading your request…",
  "Establishing a connection…",
  "Checking your Canvas workspace…",
  "Working out what needs to happen first…",
  "Planning the steps…",
  "Putting a preview together for your approval…",
];

export function warmUpLineAt(elapsedMs: number): string {
  const index = Math.floor(Math.max(0, elapsedMs) / WARM_UP_LINE_MS);
  // Holds on the last line rather than looping. A second pass through the same
  // six phrases advertises that they are on a timer.
  return WARM_UP_LINES[Math.min(index, WARM_UP_LINES.length - 1)];
}

export interface TraceBeat {
  nodeId: string;
  /** Index into trace.nodes, which is also reveal order. */
  order: number;
  /** From the start of playback. */
  startMs: number;
  holdMs: number;
}

export interface TraceTimeline {
  beats: TraceBeat[];
  totalMs: number;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * How long each node holds the screen.
 *
 * Weighted by what the step actually cost, so the animation spends its time
 * where the assistant did — a 600ms Canvas read earns more screen than a
 * resolver that returned instantly. Every node still gets an equal base share
 * on top, because most durations are legitimately 0 and a purely proportional
 * split would give those nodes no time at all.
 */
export function buildTraceTimeline(
  trace: TracePayload,
  availableMs: number = TARGET_PLAYBACK_MS,
): TraceTimeline {
  const nodes = trace.nodes;
  if (nodes.length === 0) {
    return { beats: [], totalMs: 0 };
  }

  const work = nodes.map((node) => Math.max(0, node.durationMs));
  const totalWork = work.reduce((sum, value) => sum + value, 0);
  const weights = work.map(
    (value) =>
      1 + (totalWork > 0 ? (value / totalWork) * nodes.length * 0.6 : 0),
  );
  const weightSum = weights.reduce((sum, value) => sum + value, 0);

  let holds = weights.map((weight) =>
    clamp((availableMs * weight) / weightSum, MIN_HOLD_MS, MAX_HOLD_MS),
  );

  // Weighted share first, flat bonus second: the bonus is meant to buy reading
  // time on every node equally, so it must not be scaled by how long the step
  // took.
  holds = holds.map((hold) => hold + PER_NODE_BONUS_MS);

  // A long chain cannot give every node its full hold without overrunning the
  // budget the instructor agreed to. Past that point the montage speeds up —
  // the overlay overstaying its welcome is the worse failure, and the full
  // wording is still readable in the panel afterwards.
  const ceiling = Math.min(
    availableMs + nodes.length * PER_NODE_BONUS_MS,
    MAX_PLAYBACK_MS,
  );
  const held = holds.reduce((sum, value) => sum + value, 0);
  if (held > ceiling) {
    const scale = ceiling / held;
    holds = holds.map((hold) => hold * scale);
  }

  let cursor = 0;
  const beats = nodes.map((node, index) => {
    const beat: TraceBeat = {
      nodeId: node.id,
      order: index,
      startMs: Math.round(cursor),
      holdMs: Math.round(holds[index]),
    };
    cursor += holds[index];
    return beat;
  });

  return { beats, totalMs: Math.round(cursor) };
}
