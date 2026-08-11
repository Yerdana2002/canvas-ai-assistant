import type { TraceNode, TracePayload } from "@/types/chat";

/** Geometry for drawing a trace. Pure — no React, no DOM, no measurement.
 *
 * Kept apart from the component so the shape of the graph can be reasoned
 * about (and later animated, re-paced, or re-themed) without touching layout,
 * and so a change to how it looks cannot quietly change where things are. */

export interface PositionedNode extends TraceNode {
  x: number;
  y: number;
  /** Position in emission order, which is also playback order. */
  order: number;
}

export interface TraceEdge {
  id: string;
  from: string;
  to: string;
  /** SVG path `d`. Consumers animate it by dash-offset, so it must be a
   * single continuous stroke rather than a filled shape. */
  d: string;
}

export interface TraceLayout {
  nodes: PositionedNode[];
  edges: TraceEdge[];
  width: number;
  height: number;
}

const COLUMN_WIDTH = 132;
const ROW_HEIGHT = 104;
const MARGIN_X = 46;
const MARGIN_Y = 44;
/** How far alternating nodes sit off the spine. The whole reason the graph
 * does not render as a flat row: a straight line of seven dots reads as a
 * progress bar, and a progress bar is not telling anyone that the assistant
 * made decisions. The jog is what makes it look like a route. */
const JOG = 20;

/** Nodes per row before the line wraps. Four fits a chat column at the width
 * the assistant panel actually gets; beyond that the labels collide. */
const DEFAULT_COLUMNS = 4;

/**
 * Serpentine layout: left to right, wrapping into rows, reversing direction
 * each row so the path snakes rather than jumping back to the left margin.
 *
 * Position comes from emission order, not from graph depth. For the traces
 * this app actually produces — overwhelmingly a single chain, occasionally a
 * fan-in where two resolvers feed one write — the two agree, and ordering by
 * emission keeps the drawing in the same sequence as the story being told.
 * A depth-layered layout would be more correct for a wide DAG and worse for
 * every trace we have: it would stack a linear chain into one long column.
 *
 * Edges are drawn from the real `parents` links regardless, so a fan-in still
 * renders as two lines converging even though the nodes were placed in a row.
 */
export function layoutTrace(
  trace: TracePayload,
  columns: number = DEFAULT_COLUMNS,
): TraceLayout {
  const perRow = Math.max(1, columns);
  const positions = new Map<string, { x: number; y: number }>();

  const nodes: PositionedNode[] = trace.nodes.map((node, index) => {
    const row = Math.floor(index / perRow);
    const indexInRow = index % perRow;
    // Odd rows run right-to-left so the line is continuous.
    const column = row % 2 === 0 ? indexInRow : perRow - 1 - indexInRow;
    const x = MARGIN_X + column * COLUMN_WIDTH;
    const y = MARGIN_Y + row * ROW_HEIGHT + (index % 2 === 0 ? 0 : JOG);
    positions.set(node.id, { x, y });
    return { ...node, x, y, order: index };
  });

  const edges: TraceEdge[] = [];
  for (const node of nodes) {
    for (const parentId of node.parents) {
      const from = positions.get(parentId);
      if (!from) {
        // A parent that is not in the payload. Skipping is right: the cap in
        // trace.py can truncate a long turn, and half an edge pointing into
        // nothing is worse than no edge.
        continue;
      }
      edges.push({
        id: `${parentId}->${node.id}`,
        from: parentId,
        to: node.id,
        d: edgePath(from, { x: node.x, y: node.y }),
      });
    }
  }

  const rows = Math.ceil(nodes.length / perRow);
  return {
    nodes,
    edges,
    width: MARGIN_X * 2 + (Math.min(nodes.length, perRow) - 1) * COLUMN_WIDTH,
    height: MARGIN_Y * 2 + Math.max(0, rows - 1) * ROW_HEIGHT + JOG,
  };
}

/** A curve between two nodes.
 *
 * Horizontal neighbours get a shallow S; a wrap to the next row gets a
 * vertical bulge so the line visibly turns a corner instead of cutting
 * diagonally across the labels underneath it. */
function edgePath(
  from: { x: number; y: number },
  to: { x: number; y: number },
): string {
  const sameRow = Math.abs(to.y - from.y) < ROW_HEIGHT / 2;
  if (sameRow) {
    const midX = (from.x + to.x) / 2;
    return `M ${from.x} ${from.y} C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`;
  }
  const bulge = Math.max(Math.abs(to.x - from.x) * 0.4, 34);
  return `M ${from.x} ${from.y} C ${from.x + bulge} ${from.y}, ${to.x + bulge} ${to.y}, ${to.x} ${to.y}`;
}

/** Per-node visual identity. Kinds come from services/trace.py; an unknown
 * one falls back rather than disappearing, so adding an emit() on the backend
 * never needs a matching frontend release to be visible. */
export const TRACE_KIND_STYLES: Record<
  string,
  { label: string; className: string; dot: string }
> = {
  intent: { label: "Intent", className: "text-violet-700", dot: "fill-violet-500" },
  plan: { label: "Plan", className: "text-violet-700", dot: "fill-violet-500" },
  read: { label: "Canvas", className: "text-sky-700", dot: "fill-sky-500" },
  assignment_ref: { label: "Resolve", className: "text-sky-700", dot: "fill-sky-500" },
  audience: { label: "Who", className: "text-amber-700", dot: "fill-amber-500" },
  draft: { label: "Draft", className: "text-teal-700", dot: "fill-teal-500" },
  grade_math: { label: "Grades", className: "text-amber-700", dot: "fill-amber-500" },
  preview: { label: "Ready", className: "text-emerald-700", dot: "fill-emerald-500" },
  answer: { label: "Answer", className: "text-emerald-700", dot: "fill-emerald-500" },
  clarify: { label: "Asking", className: "text-amber-700", dot: "fill-amber-500" },
  error: { label: "Problem", className: "text-destructive", dot: "fill-destructive" },
};

export function traceKindStyle(kind: string) {
  return (
    TRACE_KIND_STYLES[kind] ?? {
      label: "Step",
      className: "text-muted-foreground",
      dot: "fill-muted-foreground",
    }
  );
}
