"""A per-turn record of how the assistant reached its answer.

Every step of a chat turn already narrates itself somewhere: twelve print()
calls in chat.py ("Checking {course} for scores in {low}-{high}"), a
tool_call_logs row per Canvas read, and loop_steps holding each action and its
result. All of it was written for debugging and only ever reached a terminal.
This collects the same moments into one ordered structure the instructor can
be shown.

WHY A CONTEXTVAR, and not a parameter threaded through:
the moments worth recording live in chat.py, audience.py, resolved_set.py and
feedback_draft.py, behind call chains six frames deep. Threading a recorder
through every one of them would touch forty signatures to add a feature that
is explicitly optional, and every future resolver would have to remember to
pass it on. A ContextVar is set once, at the request boundary, and read
wherever emit() is called.

It is also the reason this cannot break anything. When no recorder is set --
every existing test, the confirm and cancel paths, the form handoffs, and any
turn with the toggle off -- emit() returns immediately and the turn runs the
code it always ran. Off is not a new branch; off is the original program.

ContextVars are per-task, so two requests in flight never see each other's
recorder.
"""

from __future__ import annotations

import time
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any

from app.core.secret_redaction import redact_secrets

# A turn that produced more than this is not a story anyone will watch, and the
# payload rides back on the chat response. The cap is a guard against a
# pathological chain, not a design target: the step budget already bounds a
# real turn well below it.
MAX_TRACE_NODES = 60

# Bubbles are cartoon speech, not logs. Anything longer than this is a payload
# dump that belongs in `detail`, where it is opened deliberately rather than
# thrown across the screen for two seconds.
BUBBLE_MAX_CHARS = 220


@dataclass
class TraceNode:
    """One thing the assistant worked out, and what it would say about it."""

    id: str
    # Edges INTO this node. Plural because a trace is a DAG, not a list: two
    # resolvers can feed one write (fan-in), and a plan step can open several
    # branches (fan-out). Defaulting to "whatever came last" gives the common
    # straight-line case for free, so only the genuinely branching call sites
    # have to say anything.
    parents: list[str]
    kind: str
    title: str
    bubble: str
    # Structured backing for the expandable panel. Never rendered as the
    # bubble -- this is where a full student list or a raw payload goes.
    detail: dict[str, Any]
    status: str
    # Both relative to the start of the turn. duration_ms is what the step
    # really cost; playback uses it to weight how long a node holds the screen,
    # so the animation spends its time where the assistant did.
    started_ms: int
    duration_ms: int


@dataclass
class TraceRecorder:
    nodes: list[TraceNode] = field(default_factory=list)
    _t0: float = field(default_factory=time.monotonic)
    _last_id: str | None = None
    _counter: int = 0

    def add(
        self,
        kind: str,
        title: str,
        bubble: str,
        *,
        detail: dict[str, Any] | None = None,
        parents: list[str] | None = None,
        status: str = "ok",
        duration_ms: int = 0,
    ) -> str | None:
        if len(self.nodes) >= MAX_TRACE_NODES:
            return None
        self._counter += 1
        node_id = f"n{self._counter}"
        # Redacted even though this is shown to the instructor who owns the
        # data. The concern is not student names -- those are exactly what
        # makes the audience node worth seeing -- it is that bubble text is
        # sometimes built from exception detail, and a Canvas token can end up
        # in one.
        text = redact_secrets(bubble or "")
        if len(text) > BUBBLE_MAX_CHARS:
            text = text[: BUBBLE_MAX_CHARS - 1].rstrip() + "…"
        self.nodes.append(
            TraceNode(
                id=node_id,
                parents=parents if parents is not None else ([self._last_id] if self._last_id else []),
                kind=kind,
                title=title,
                bubble=text,
                detail=detail or {},
                status=status,
                started_ms=int((time.monotonic() - self._t0) * 1000),
                duration_ms=duration_ms,
            )
        )
        self._last_id = node_id
        return node_id

    def payload(self) -> dict[str, Any] | None:
        """The trace as it goes over the wire, or None when there is nothing
        worth showing. A turn that produced one node has no shape to draw."""
        if len(self.nodes) < 2:
            return None
        return {
            "total_ms": int((time.monotonic() - self._t0) * 1000),
            "nodes": [
                {
                    "id": n.id,
                    "parents": n.parents,
                    "kind": n.kind,
                    "title": n.title,
                    "bubble": n.bubble,
                    "detail": n.detail,
                    "status": n.status,
                    "started_ms": n.started_ms,
                    "duration_ms": n.duration_ms,
                }
                for n in self.nodes
            ],
        }


_recorder: ContextVar[TraceRecorder | None] = ContextVar("trace_recorder", default=None)


@contextmanager
def use_trace(enabled: bool):
    """Record this turn, or don't.

    Wrapped around the call at the request boundary rather than inside
    handle_chat_message: that function has a dozen return statements, and
    re-indenting eight hundred lines into a `with` block to add an optional
    feature is exactly the kind of change that breaks something unrelated. The
    ContextVar reaches the whole call tree from here regardless.
    """
    if not enabled:
        yield None
        return
    recorder = TraceRecorder()
    token = _recorder.set(recorder)
    try:
        yield recorder
    finally:
        _recorder.reset(token)


def emit(
    kind: str,
    title: str,
    bubble: str,
    *,
    detail: dict[str, Any] | None = None,
    parents: list[str] | None = None,
    status: str = "ok",
    duration_ms: int = 0,
) -> str | None:
    """Record a step, if anyone is recording. Returns the node id so a later
    fan-in can name this node as a parent, or None when tracing is off."""
    recorder = _recorder.get()
    if recorder is None:
        return None
    return recorder.add(
        kind, title, bubble,
        detail=detail, parents=parents, status=status, duration_ms=duration_ms,
    )


@contextmanager
def timed(kind: str, title: str):
    """Record a step once the block finishes, timing it.

    The bubble usually depends on what the block found, so it is supplied at
    the end rather than up front: `with timed(...) as step: ...; step.done(...)`.
    """

    class _Step:
        def __init__(self) -> None:
            self.bubble = ""
            self.detail: dict[str, Any] = {}
            self.status = "ok"

        def done(self, bubble: str, **detail: Any) -> None:
            self.bubble = bubble
            self.detail = detail

        def failed(self, bubble: str, **detail: Any) -> None:
            self.bubble = bubble
            self.detail = detail
            self.status = "error"

    step = _Step()
    started = time.monotonic()
    try:
        yield step
    finally:
        if step.bubble:
            emit(
                kind, title, step.bubble,
                detail=step.detail,
                status=step.status,
                duration_ms=int((time.monotonic() - started) * 1000),
            )
