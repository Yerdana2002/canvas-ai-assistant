import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TraceOverlay } from "@/components/chat/trace/TraceOverlay";
import { MIN_WARM_UP_MS, WARM_UP_LINES } from "@/lib/trace-playback";
import type { TracePayload } from "@/types/chat";

const TRACE: TracePayload = {
  totalMs: 3047,
  nodes: [
    {
      id: "n1", parents: [], kind: "intent", title: "Read the request",
      bubble: "They want to change grades or leave feedback.",
      detail: {}, status: "ok", startedMs: 2426, durationMs: 0,
    },
    {
      id: "n2", parents: ["n1"], kind: "read", title: "Read submissions",
      bubble: "Found 9 submissions.",
      detail: {}, status: "ok", startedMs: 2726, durationMs: 284,
    },
    {
      id: "n3", parents: ["n2"], kind: "grade_math", title: "Work out each new grade",
      bubble: "Student Two 33→30, Yerdana Maulenbay 41→38.",
      detail: {}, status: "ok", startedMs: 3042, durationMs: 0,
    },
  ],
};

/** jsdom has no real media queries; default to "motion is fine" and let the
 * reduced-motion test opt in. */
function stubMatchMedia(reduced: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: reduced,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

/** Push time forward inside act() so effects and timers settle together. */
function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  stubMatchMedia(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TraceOverlay", () => {
  it("covers the wait with copy that claims nothing", () => {
    render(<TraceOverlay responseReady={false} onDone={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "Working this out" })).toBeInTheDocument();
    expect(screen.getByText(WARM_UP_LINES[0])).toBeInTheDocument();

    advance(1600);
    expect(screen.getByText(WARM_UP_LINES[1])).toBeInTheDocument();
  });

  it("holds the reply until the warm-up floor has passed", () => {
    // The instructor's requirement in one assertion: an answer that lands at
    // two seconds is not shown at two seconds.
    const onDone = vi.fn();
    const { rerender } = render(
      <TraceOverlay responseReady={false} onDone={onDone} />,
    );

    advance(2000);
    rerender(<TraceOverlay responseReady trace={TRACE} onDone={onDone} />);

    // Still warming up — no node has been drawn.
    expect(screen.queryByText(/Found 9 submissions/)).not.toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();

    advance(MIN_WARM_UP_MS);
    expect(screen.getByText(/They want to change grades/)).toBeInTheDocument();
  });

  it("walks the nodes one at a time and then releases the reply", () => {
    const onDone = vi.fn();
    render(<TraceOverlay responseReady trace={TRACE} onDone={onDone} />);

    advance(MIN_WARM_UP_MS);
    expect(screen.getByText(/They want to change grades/)).toBeInTheDocument();
    expect(screen.getByText("1 of 3")).toBeInTheDocument();

    // A beat is comfortably under 3s even at its longest — see
    // MAX_HOLD_MS plus the per-node bonus in trace-playback.ts.
    advance(3000);
    expect(screen.getByText(/Found 9 submissions/)).toBeInTheDocument();

    advance(3000);
    expect(screen.getByText(/Student Two 33→30/)).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();

    advance(3000);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("lets Escape out immediately", () => {
    // Holding someone's answer hostage is only defensible with an exit.
    const onDone = vi.fn();
    render(<TraceOverlay responseReady trace={TRACE} onDone={onDone} />);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("releases the reply once and only once", () => {
    // Skip mid-playback used to leave the beat timer running, which fired
    // onDone a second time and committed the turn twice.
    const onDone = vi.fn();
    render(<TraceOverlay responseReady trace={TRACE} onDone={onDone} />);

    advance(MIN_WARM_UP_MS);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    advance(20000);

    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("does not pad a turn that had nothing to draw", () => {
    const onDone = vi.fn();
    render(<TraceOverlay responseReady onDone={onDone} />);

    advance(MIN_WARM_UP_MS);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("gets out of the way entirely for reduced motion", () => {
    // No overlay, no padding, no waiting — straight to the answer and the
    // static panel underneath it.
    stubMatchMedia(true);
    const onDone = vi.fn();
    render(<TraceOverlay responseReady trace={TRACE} onDone={onDone} />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
