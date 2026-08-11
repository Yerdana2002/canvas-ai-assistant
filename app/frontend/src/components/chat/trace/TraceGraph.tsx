import { layoutTrace, traceKindStyle } from "@/lib/trace-layout";
import { cn } from "@/lib/utils";
import type { TracePayload } from "@/types/chat";

interface TraceGraphProps {
  trace: TracePayload;
  /** Nodes up to this order render as reached; the rest sit dimmed and
   * waiting. Undefined means "all of them", which is the static case.
   * Playback drives this later without the component needing to know it is
   * being played. */
  revealedThrough?: number;
  /** The node whose bubble is currently up. Null shows none. */
  focusedId?: string | null;
  onFocus?: (nodeId: string) => void;
}

/** The route the assistant took, as a drawing.
 *
 * Static here by design — Phase 1 is about whether the graph is legible and
 * whether the bubbles are worth reading. It already accepts the two props
 * playback will drive (revealedThrough, focusedId) so animating it later is a
 * matter of changing them over time rather than rewriting this. */
export function TraceGraph({
  trace,
  revealedThrough,
  focusedId = null,
  onFocus,
}: TraceGraphProps) {
  const layout = layoutTrace(trace);
  const reached = revealedThrough ?? layout.nodes.length - 1;

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="w-full max-w-full"
      style={{ height: layout.height }}
      role="img"
      aria-label={`How the assistant worked this out, in ${trace.nodes.length} steps`}
    >
      {layout.edges.map((edge) => {
        const target = layout.nodes.find((n) => n.id === edge.to);
        const isReached = (target?.order ?? 0) <= reached;
        return (
          <path
            key={edge.id}
            d={edge.d}
            fill="none"
            strokeWidth={2}
            strokeLinecap="round"
            className={cn(
              "transition-opacity duration-500",
              isReached ? "stroke-border" : "stroke-border/30",
            )}
          />
        );
      })}

      {layout.nodes.map((node) => {
        const style = traceKindStyle(node.kind);
        const isReached = node.order <= reached;
        const isFocused = node.id === focusedId;
        return (
          <g
            key={node.id}
            className={cn(
              "transition-opacity duration-300",
              isReached ? "opacity-100" : "opacity-30",
              onFocus && "cursor-pointer",
            )}
            onClick={onFocus ? () => onFocus(node.id) : undefined}
          >
            {isFocused ? (
              <circle
                cx={node.x}
                cy={node.y}
                r={16}
                className="fill-primary/10 stroke-primary/40"
                strokeWidth={1.5}
              />
            ) : null}
            <circle
              cx={node.x}
              cy={node.y}
              r={9}
              className={cn(style.dot, "stroke-background")}
              strokeWidth={2.5}
            />
            {/* Order is worth showing: it is the one thing a still image
                cannot convey about a route that doubles back across rows. */}
            <text
              x={node.x}
              y={node.y + 3}
              textAnchor="middle"
              className="fill-background text-[9px] font-semibold"
            >
              {node.order + 1}
            </text>
            <text
              x={node.x}
              y={node.y + 26}
              textAnchor="middle"
              className={cn("text-[10px] font-medium", style.className)}
            >
              {truncate(node.title, 18)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
