import { describe, expect, it } from "vitest";

import {
  MAX_PLAYBACK_MS,
  MIN_WARM_UP_MS,
  WARM_UP_LINES,
  buildTraceTimeline,
  warmUpLineAt,
} from "@/lib/trace-playback";
import type { TraceNode, TracePayload } from "@/types/chat";

function node(id: string, durationMs: number): TraceNode {
  return {
    id,
    parents: [],
    kind: "read",
    title: "Step",
    bubble: "Something happened.",
    detail: {},
    status: "ok",
    startedMs: 0,
    durationMs,
  };
}

function trace(...durations: number[]): TracePayload {
  return {
    totalMs: durations.reduce((sum, value) => sum + value, 0),
    nodes: durations.map((duration, index) => node(`n${index + 1}`, duration)),
  };
}

describe("buildTraceTimeline", () => {
  it("gives every node a turn, in order, with no gaps", () => {
    const timeline = buildTraceTimeline(trace(0, 0, 0, 0, 0, 0));

    expect(timeline.beats).toHaveLength(6);
    expect(timeline.beats.map((beat) => beat.order)).toEqual([0, 1, 2, 3, 4, 5]);
    for (let index = 1; index < timeline.beats.length; index += 1) {
      const previous = timeline.beats[index - 1];
      expect(timeline.beats[index].startMs).toBe(
        previous.startMs + previous.holdMs,
      );
    }
  });

  it("spends its time where the assistant spent its own", () => {
    // One slow Canvas read among instant resolvers. The slow one should hold
    // longer — that is the whole claim the animation is making about itself.
    const timeline = buildTraceTimeline(trace(0, 0, 900, 0));
    const holds = timeline.beats.map((beat) => beat.holdMs);

    expect(holds[2]).toBeGreaterThan(holds[0]);
    expect(holds[0]).toEqual(holds[1]);
  });

  it("paces evenly when every step was instant", () => {
    // The common case: resolvers that return in microseconds. With nothing to
    // weight by, a proportional split would give every node zero.
    const holds = buildTraceTimeline(trace(0, 0, 0)).beats.map((b) => b.holdMs);

    expect(new Set(holds).size).toBe(1);
    expect(holds[0]).toBeGreaterThan(0);
  });

  it("gives every node time to actually be read", () => {
    // The instructor's correction after watching it: legible is not the same
    // as followable. Every beat carries a flat +750ms on top of its share.
    const holds = buildTraceTimeline(trace(0, 0, 0, 0, 0, 0)).beats.map(
      (beat) => beat.holdMs,
    );

    for (const hold of holds) {
      expect(hold).toBeGreaterThanOrEqual(1400);
    }
  });

  it("stays inside the budget however long the chain gets", () => {
    // MAX_TRACE_NODES is 60. Sixty nodes at a comfortable hold would run for
    // the best part of a minute, which is not a thing anyone agreed to.
    const long = trace(...Array.from({ length: 60 }, () => 0));
    const timeline = buildTraceTimeline(long);

    expect(timeline.beats).toHaveLength(60);
    expect(timeline.totalMs).toBeLessThanOrEqual(MAX_PLAYBACK_MS + 60);
  });

  it("does not let one enormous step eat the whole show", () => {
    // A 40-second Canvas timeout is a fact about the network, not a beat.
    const timeline = buildTraceTimeline(trace(0, 40000, 0));

    expect(timeline.beats[1].holdMs).toBeLessThanOrEqual(1900 + 750);
    expect(timeline.beats[0].holdMs).toBeGreaterThan(0);
  });

  it("has nothing to play for an empty trace", () => {
    expect(buildTraceTimeline({ totalMs: 0, nodes: [] })).toEqual({
      beats: [],
      totalMs: 0,
    });
  });

  it("keeps the whole turn bounded", () => {
    // The 15s ceiling was the instructor's own number, then they watched it
    // and asked for slower — so a six-node turn now runs ~17s end to end and
    // the guarantee that survives is the bound, not the old figure.
    const timeline = buildTraceTimeline(trace(0, 300, 0, 700, 0, 0));
    expect(MIN_WARM_UP_MS + timeline.totalMs).toBeLessThanOrEqual(
      MIN_WARM_UP_MS + MAX_PLAYBACK_MS,
    );
  });
});

describe("warmUpLineAt", () => {
  it("moves through the lines as the wait goes on", () => {
    expect(warmUpLineAt(0)).toBe(WARM_UP_LINES[0]);
    expect(warmUpLineAt(1600)).toBe(WARM_UP_LINES[1]);
    expect(warmUpLineAt(3100)).toBe(WARM_UP_LINES[2]);
  });

  it("holds on the last line rather than looping", () => {
    // Coming back around to "Reading your request…" tells the instructor the
    // copy is on a timer and knows nothing.
    expect(warmUpLineAt(600000)).toBe(WARM_UP_LINES[WARM_UP_LINES.length - 1]);
  });

  it("never claims anything about their data", () => {
    // The line the instructor drew: padding is acceptable, invented findings
    // are not. Nothing here may contain a number or name a Canvas object.
    for (const line of WARM_UP_LINES) {
      expect(line).not.toMatch(/\d/);
      expect(line).not.toMatch(
        /\b(student|assignment|submission|grade|quiz|found)\b/i,
      );
    }
  });
});
