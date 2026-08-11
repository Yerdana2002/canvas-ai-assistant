import { Route, X } from "lucide-react";
import { useState } from "react";

import { TraceGraph } from "@/components/chat/trace/TraceGraph";
import { Button } from "@/components/ui/button";
import { traceKindStyle } from "@/lib/trace-layout";
import { cn } from "@/lib/utils";
import type { TracePayload } from "@/types/chat";

interface TracePanelProps {
  trace: TracePayload;
}

/** The trace attached to one reply.
 *
 * Open by default, which is a correction: the first cut collapsed it on the
 * reasoning that a graph unfolding under every answer would be noise. That
 * reasoning was wrong, because it assumed traces arrive unrequested. They
 * never do — a trace exists only when the instructor turned Graphical on for
 * that turn, so hiding it behind a second click asks them to opt in twice and
 * makes the toggle look like it did nothing.
 */
export function TracePanel({ trace }: TracePanelProps) {
  const [isOpen, setIsOpen] = useState(true);
  const [focusedId, setFocusedId] = useState<string | null>(
    trace.nodes[0]?.id ?? null,
  );

  if (trace.nodes.length < 2) {
    return null;
  }

  if (!isOpen) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          setIsOpen(true);
          setFocusedId(trace.nodes[0]?.id ?? null);
        }}
        className="h-7 gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <Route className="size-3.5" aria-hidden="true" />
        How I worked this out
        <span className="text-muted-foreground/70">
          ({trace.nodes.length} steps)
        </span>
      </Button>
    );
  }

  const focused =
    trace.nodes.find((node) => node.id === focusedId) ?? trace.nodes[0];

  return (
    <div className="space-y-3 rounded-xl border bg-muted/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">
          {trace.nodes.length} steps · {formatDuration(trace.totalMs)}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setIsOpen(false)}
          className="size-6"
          aria-label="Hide the steps"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      <div className="overflow-x-auto">
        <TraceGraph
          trace={trace}
          focusedId={focused?.id ?? null}
          onFocus={setFocusedId}
        />
      </div>

      {focused ? (
        <div className="space-y-1.5 rounded-lg border bg-background p-3">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "text-[10px] font-semibold uppercase tracking-wide",
                traceKindStyle(focused.kind).className,
              )}
            >
              {traceKindStyle(focused.kind).label}
            </span>
            <span className="text-xs font-medium">{focused.title}</span>
            {focused.durationMs > 0 ? (
              <span className="ml-auto text-[10px] text-muted-foreground">
                {formatDuration(focused.durationMs)}
              </span>
            ) : null}
          </div>
          {/* The bubble text, which in the animated mode is the thing that
              floats above the node. Here it just sits still. */}
          <p className="text-sm leading-relaxed">{focused.bubble}</p>
        </div>
      ) : null}

      {/* Every bubble in order, so the whole thing can be read as prose
          without clicking seven times. This is also the reduced-motion
          rendering Phase 2 falls back to. */}
      <ol className="space-y-1 border-t pt-2">
        {trace.nodes.map((node, index) => (
          <li key={node.id}>
            <button
              type="button"
              onClick={() => setFocusedId(node.id)}
              className={cn(
                "w-full rounded px-1.5 py-1 text-left text-xs leading-snug transition-colors",
                node.id === focused?.id
                  ? "bg-muted font-medium"
                  : "text-muted-foreground hover:bg-muted/60",
              )}
            >
              <span className="mr-1.5 tabular-nums opacity-60">
                {index + 1}.
              </span>
              {node.bubble}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}
