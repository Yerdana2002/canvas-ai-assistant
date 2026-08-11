import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { TracePanel } from "@/components/chat/trace/TracePanel";
import { layoutTrace } from "@/lib/trace-layout";
import type { TracePayload } from "@/types/chat";

/** The trace the backend actually produced for
 * "send a well done feedback to students who scored between 75 and 90 on
 * testing event 2 and bump their grades up by 2 marks" — copied from a real
 * run rather than invented, so the component is exercised against the shape
 * services/trace.py emits. */
const REAL_TRACE: TracePayload = {
  totalMs: 117,
  nodes: [
    {
      id: "n1", parents: [], kind: "intent", title: "Read the request",
      bubble: "They want to change grades or leave feedback.",
      detail: {}, status: "ok", startedMs: 75, durationMs: 0,
    },
    {
      id: "n2", parents: ["n1"], kind: "read", title: "Look up assignments",
      bubble: "Found 1 assignment.",
      detail: {}, status: "ok", startedMs: 95, durationMs: 13,
    },
    {
      id: "n3", parents: ["n2"], kind: "assignment_ref", title: "Resolve the assignment",
      bubble: "Working on testing event 2, in Capstone Project.",
      detail: {}, status: "ok", startedMs: 101, durationMs: 0,
    },
    {
      id: "n4", parents: ["n3"], kind: "read", title: "Read submissions",
      bubble: "Found 3 submissions.",
      detail: {}, status: "ok", startedMs: 107, durationMs: 3,
    },
    {
      id: "n5", parents: ["n4"], kind: "audience", title: "Work out who this is for",
      bubble:
        "Read as 75-90 percent — the assignment is out of 100 points, so points and percent select the same students. 2 students: Alice Chen, Bao Tran.",
      detail: {}, status: "ok", startedMs: 108, durationMs: 0,
    },
    {
      id: "n6", parents: ["n5"], kind: "grade_math", title: "Work out each new grade",
      bubble: "Alice Chen 78→80, Bao Tran 88→90.",
      detail: {}, status: "ok", startedMs: 108, durationMs: 0,
    },
    {
      id: "n7", parents: ["n6"], kind: "preview", title: "Ready for approval",
      bubble: "Grades are staged in the Grades tab for you to review and approve.",
      detail: {}, status: "ok", startedMs: 112, durationMs: 0,
    },
  ],
};

describe("TracePanel", () => {
  it("shows the working without a second click", async () => {
    // A trace only exists because the instructor turned Graphical on for that
    // turn. Collapsing it behind a button asks them to opt in twice, and the
    // first cut did exactly that — which made the toggle look like it had
    // done nothing at all.
    render(<TracePanel trace={REAL_TRACE} />);

    expect(screen.getByText(/Alice Chen 78→80, Bao Tran 88→90\./)).toBeInTheDocument();
    expect(screen.getByText(/7 steps/)).toBeInTheDocument();
  });

  it("can be hidden once read", async () => {
    const user = userEvent.setup();
    render(<TracePanel trace={REAL_TRACE} />);

    await user.click(screen.getByRole("button", { name: "Hide the steps" }));

    expect(screen.queryByText(/Alice Chen 78/)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /How I worked this out/ }),
    ).toBeInTheDocument();
  });

  it("shows every step's own words, in order", () => {
    render(<TracePanel trace={REAL_TRACE} />);

    const steps = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(steps).toHaveLength(7);
    expect(steps[0]).toHaveTextContent("They want to change grades or leave feedback.");
    expect(steps[4]).toHaveTextContent(/Read as 75-90 percent/);
    expect(steps[6]).toHaveTextContent(/Grades are staged in the Grades tab/);
  });

  it("renders nothing for a turn with no shape to draw", () => {
    const { container } = render(
      <TracePanel trace={{ totalMs: 4, nodes: [REAL_TRACE.nodes[0]] }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("layoutTrace", () => {
  it("draws an edge for every parent link", () => {
    const layout = layoutTrace(REAL_TRACE);
    expect(layout.nodes).toHaveLength(7);
    expect(layout.edges).toHaveLength(6);
    expect(layout.edges.every((edge) => edge.d.startsWith("M "))).toBe(true);
  });

  it("snakes rather than jumping back to the left margin", () => {
    // Row 0 runs left to right; row 1 runs right to left, so the line is
    // continuous instead of teleporting across the card between steps 4 and 5.
    const layout = layoutTrace(REAL_TRACE, 4);
    const xs = layout.nodes.map((node) => node.x);
    expect(xs[0]).toBeLessThan(xs[3]);
    expect(xs[4]).toBeGreaterThan(xs[6]);
  });

  it("offsets alternating nodes so the path reads as a route, not a bar", () => {
    const layout = layoutTrace(REAL_TRACE, 4);
    expect(layout.nodes[0].y).not.toEqual(layout.nodes[1].y);
  });

  it("skips an edge whose parent was truncated away", () => {
    // MAX_TRACE_NODES can cut a long turn off mid-chain. Half an edge
    // pointing into nothing is worse than no edge.
    const orphaned: TracePayload = {
      totalMs: 10,
      nodes: [
        { ...REAL_TRACE.nodes[0], id: "n5", parents: ["n4"] },
        { ...REAL_TRACE.nodes[1], id: "n6", parents: ["n5"] },
      ],
    };
    const layout = layoutTrace(orphaned);
    expect(layout.edges).toHaveLength(1);
    expect(layout.edges[0].from).toBe("n5");
  });
});
