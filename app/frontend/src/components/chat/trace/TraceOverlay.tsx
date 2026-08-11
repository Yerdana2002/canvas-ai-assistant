import { Route } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { TraceGraph } from "@/components/chat/trace/TraceGraph";
import { Button } from "@/components/ui/button";
import {
  MIN_WARM_UP_MS,
  WARM_UP_LINE_MS,
  buildTraceTimeline,
  warmUpLineAt,
} from "@/lib/trace-playback";
import { traceKindStyle } from "@/lib/trace-layout";
import { cn } from "@/lib/utils";
import type { TracePayload } from "@/types/chat";

interface TraceOverlayProps {
  /** The turn has come back. Until then there is nothing to play. */
  responseReady: boolean;
  /** Absent when the turn was recorded but had no shape worth drawing. */
  trace?: TracePayload;
  /** Playback finished, was skipped, or had nothing to show. The caller
   * releases the held reply here — this component never touches messages. */
  onDone: () => void;
}

/** Watches for the OS "reduce motion" setting.
 *
 * Read live rather than once: someone who turns it on mid-session has said
 * something about how they want software to behave, not just about this page.
 */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

/**
 * The turn, played back over a dark blur while the answer waits behind it.
 *
 * Two phases. The warm-up runs from the moment Enter is pressed, saying only
 * things that are true of every turn (see WARM_UP_LINES) because at that point
 * nothing is known yet. Once the response has landed AND the warm-up floor has
 * passed, the graph draws itself a node at a time with the assistant's own
 * words above each one.
 *
 * Escape, the Skip button, or a click on the backdrop ends it immediately and
 * releases the reply. Holding someone's answer hostage to an animation is only
 * acceptable while leaving is one keystroke away — and the same graph is still
 * on the message afterwards, so skipping costs nothing.
 *
 * With prefers-reduced-motion the whole thing collapses to "release the reply
 * as soon as it arrives": no overlay time, no padding, straight to the static
 * panel underneath.
 */
export function TraceOverlay({
  responseReady,
  trace,
  onDone,
}: TraceOverlayProps) {
  // Stamped in an effect, not during render: reading the clock while
  // rendering is impure, and a re-render would move the start of the wait.
  const startedAtRef = useRef<number | null>(null);
  const doneRef = useRef(false);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    startedAtRef.current ??= Date.now();
  }, []);

  const elapsed = () => Date.now() - (startedAtRef.current ?? Date.now());

  // -1 is the warm-up; 0..n-1 are nodes.
  const [beatIndex, setBeatIndex] = useState(-1);
  const [warmElapsed, setWarmElapsed] = useState(0);

  const timeline = useMemo(
    () => (trace ? buildTraceTimeline(trace) : null),
    [trace],
  );

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone();
  }, [onDone]);

  // Warm-up copy advances on its own clock so the line keeps changing while
  // the request is still out — the one stretch where there is nothing real to
  // report.
  useEffect(() => {
    if (beatIndex >= 0) return;
    const timer = window.setInterval(() => {
      setWarmElapsed(elapsed());
    }, WARM_UP_LINE_MS / 3);
    return () => window.clearInterval(timer);
  }, [beatIndex]);

  // Start playback once the answer is in and the floor has passed.
  useEffect(() => {
    if (!responseReady || beatIndex >= 0) return;

    if (reducedMotion) {
      finish();
      return;
    }

    const remaining = MIN_WARM_UP_MS - elapsed();
    const timer = window.setTimeout(
      () => {
        if (!timeline || timeline.beats.length === 0) {
          // Graphical was on but the turn had no shape. The note on the
          // message says so; padding the overlay to thirteen seconds to
          // announce nothing would be the actual insult.
          finish();
          return;
        }
        setBeatIndex(0);
      },
      Math.max(0, remaining),
    );
    return () => window.clearTimeout(timer);
  }, [responseReady, beatIndex, reducedMotion, timeline, finish]);

  // Advance through the nodes.
  useEffect(() => {
    if (beatIndex < 0 || !timeline) return;
    const beat = timeline.beats[beatIndex];
    if (!beat) return;

    const timer = window.setTimeout(() => {
      if (beatIndex + 1 >= timeline.beats.length) {
        finish();
      } else {
        setBeatIndex(beatIndex + 1);
      }
    }, beat.holdMs);
    return () => window.clearTimeout(timer);
  }, [beatIndex, timeline, finish]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [finish]);

  if (reducedMotion) {
    return null;
  }

  const node =
    beatIndex >= 0 && trace ? trace.nodes[beatIndex] ?? null : null;
  const total = trace?.nodes.length ?? 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Working this out"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-md"
      onClick={finish}
    >
      <div
        // The card keeps its own background so the bubbles stay readable in
        // both themes; the blur belongs to the backdrop, not the content.
        className="animate-in fade-in-0 zoom-in-95 w-full max-w-xl rounded-2xl border bg-background p-5 shadow-2xl duration-200"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-center gap-2">
          <Route className="size-4 text-primary" aria-hidden="true" />
          <p className="text-sm font-medium">
            {node ? "Working this out" : "Getting started"}
          </p>
          {node ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {beatIndex + 1} of {total}
            </span>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={finish}
            className="ml-auto h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            Skip
          </Button>
        </div>

        {node && trace ? (
          <div className="space-y-4">
            {/* The bubble is keyed by node so React remounts it and the
                entrance animation replays for every step. Without the key it
                would swap text in place and read as one long caption. */}
            <div
              key={node.id}
              className="animate-in fade-in-0 slide-in-from-bottom-2 relative rounded-2xl rounded-bl-md border bg-muted/60 px-4 py-3 duration-300"
              aria-live="polite"
            >
              <p
                className={cn(
                  "mb-1 text-[10px] font-semibold uppercase tracking-wide",
                  traceKindStyle(node.kind).className,
                )}
              >
                {traceKindStyle(node.kind).label}
              </p>
              <p className="text-sm leading-relaxed">{node.bubble}</p>
            </div>

            <div className="overflow-x-auto">
              <TraceGraph
                trace={trace}
                revealedThrough={beatIndex}
                focusedId={node.id}
              />
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3 py-8">
            <span className="flex gap-1" aria-hidden="true">
              <Dot delay="0ms" />
              <Dot delay="150ms" />
              <Dot delay="300ms" />
            </span>
            {/* Keyed so each new line fades in rather than snapping. */}
            <p
              key={warmUpLineAt(warmElapsed)}
              className="animate-in fade-in-0 text-sm text-muted-foreground duration-500"
              aria-live="polite"
            >
              {warmUpLineAt(warmElapsed)}
            </p>
          </div>
        )}

        <p className="mt-4 text-[11px] text-muted-foreground">
          Press Esc to skip — the steps stay on the reply either way.
        </p>
      </div>
    </div>
  );
}

function Dot({ delay }: { delay: string }) {
  return (
    <span
      className="size-1.5 animate-bounce rounded-full bg-primary/60"
      style={{ animationDelay: delay }}
    />
  );
}
