import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { forgetTurnTraces } from "@/lib/trace-session-store";
import { InstructorAssistantPage } from "@/pages/Instructor/InstructorAssistantPage";
import { renderWithInstitution } from "@test/utils/renderWithInstitution";

/**
 * The Graphical toggle, end to end through everything except the socket.
 *
 * Every other test of this feature stubs a layer: ChatWindow.test.tsx mocks
 * sendAssistantMessage, TracePanel.test.tsx hands the component a ready-made
 * payload. Each passed while the feature was, in the instructor's words,
 * showing "no change in UI except for the graphic toggle" — because the break
 * was never inside a layer, it was between them.
 *
 * So this one starts at the real page, clicks the real switch, lets the real
 * sendAssistantMessage build the real request body, and fakes only fetch —
 * returning the snake_case envelope the backend actually sends. It asserts
 * both halves: that `graphical` leaves the browser true, and that the graph
 * arrives on screen.
 */

const mockUseAuth = vi.fn();
const mockNavigate = vi.hoisted(() => vi.fn());
const mockListAssistantConversations = vi.hoisted(() => vi.fn());
const mockFetchConversation = vi.hoisted(() => vi.fn());
const mockListDeferred = vi.hoisted(() => vi.fn());
const mockFetchProviders = vi.hoisted(() => vi.fn());

vi.mock("react-router-dom", async () => {
  const actual =
    await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock("@/contexts/AuthContext", async () => {
  const actual =
    await vi.importActual<typeof import("@/contexts/AuthContext")>(
      "@/contexts/AuthContext",
    );
  return { ...actual, useAuth: () => mockUseAuth() };
});

// Everything the page loads on mount is stubbed; sendAssistantMessage is
// deliberately NOT, because the bug being guarded against could just as easily
// live in the request it builds as in the component that renders the reply.
vi.mock("@/services/assistant", async () => {
  const actual =
    await vi.importActual<typeof import("@/services/assistant")>(
      "@/services/assistant",
    );
  return {
    ...actual,
    fetchConversation: mockFetchConversation,
    listAssistantConversations: mockListAssistantConversations,
    listDeferredAssistantRequests: mockListDeferred,
    syncAssistantCourseContext: vi.fn().mockResolvedValue({
      conversationId: 1,
      courseContext: { index: 1, local_course_id: 1 },
    }),
  };
});

vi.mock("@/services/instructorLlmProviders", async () => {
  const actual =
    await vi.importActual<typeof import("@/services/instructorLlmProviders")>(
      "@/services/instructorLlmProviders",
    );
  return { ...actual, fetchInstructorLlmProviders: mockFetchProviders };
});

/** The shape services/trace.py puts on the wire: snake_case, and `trace`
 * beside `reply` rather than inside it. Copied from a real graded turn. */
const WIRE_TRACE = {
  total_ms: 2140,
  nodes: [
    {
      id: "n1",
      parents: [],
      kind: "intent",
      title: "Read the request",
      bubble: "They want to change grades or leave feedback.",
      detail: {},
      status: "ok",
      started_ms: 12,
      duration_ms: 0,
    },
    {
      id: "n2",
      parents: ["n1"],
      kind: "read",
      title: "Read submissions",
      bubble: "Found 8 submissions.",
      detail: {},
      status: "ok",
      started_ms: 210,
      duration_ms: 640,
    },
    {
      id: "n3",
      parents: ["n2"],
      kind: "audience",
      title: "Work out who this is for",
      bubble: "2 students: Student Two, Yerdana Maulenbay.",
      detail: {},
      status: "ok",
      started_ms: 880,
      duration_ms: 4,
    },
    {
      id: "n4",
      parents: ["n3"],
      kind: "grade_math",
      title: "Work out each new grade",
      bubble: "Student Two 33→30, Yerdana Maulenbay 41→38.",
      detail: {},
      status: "ok",
      started_ms: 900,
      duration_ms: 0,
    },
  ],
};

const REPLY = {
  action: "respond",
  message: "Subtracting 3 from 2 already-graded students in Capstone Project.",
};

function chatEnvelope(withTrace: boolean) {
  return {
    conversation_id: 42,
    is_error: false,
    reply: REPLY,
    ...(withTrace ? { trace: WIRE_TRACE } : {}),
  };
}

/** What GET /chat/conversations/42 returns once the turn is persisted: the
 * same reply, as the stored JSON string, and no trace — traces are
 * deliberately not written into messages.content. */
function storedConversation() {
  return {
    id: 42,
    course_id: 946,
    created_at: "2026-08-11T12:08:36.000Z",
    messages: [
      {
        id: 900,
        role: "user",
        content: "deduct 3 marks from students who scored between 63 and 95",
        created_at: "2026-08-11T12:08:36.000Z",
      },
      {
        id: 901,
        role: "assistant",
        content: JSON.stringify(REPLY),
        created_at: "2026-08-11T12:08:39.000Z",
      },
    ],
    workflow_statuses: {},
  };
}

function stubFetch(withTrace: boolean) {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify(chatEnvelope(withTrace)), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function sentBody(fetchMock: ReturnType<typeof stubFetch>) {
  const init = fetchMock.mock.calls.at(-1)?.[1] as RequestInit | undefined;
  return JSON.parse(String(init?.body ?? "{}"));
}

/** jsdom has no media queries. Most tests here run as "reduced motion", which
 * makes TraceOverlay stand aside and release the reply immediately — that
 * keeps them about wiring and persistence, which is what they are for. The
 * choreography itself is covered in components/chat/TraceOverlay.test.tsx, and
 * the hold is covered by its own test below with motion switched on. */
function stubMatchMedia(reducedMotion: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: reducedMotion,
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

async function sendWithGraphicalOn(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("switch", { name: "Graphical" }));
  await user.type(
    screen.getByRole("textbox", { name: "Chat message" }),
    "deduct 3 marks from students who scored between 63 and 95",
  );
  await user.click(screen.getByRole("button", { name: /send/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  mockUseAuth.mockReturnValue({
    user: {
      id: 1,
      email: "glen@example.com",
      name: "Glen",
      role: "instructor",
      is_active: true,
      has_canvas_token: true,
      canvas_connections: [
        {
          id: 1,
          canvas_url: "https://canvas.example.edu",
          created_at: "2026-06-26T00:00:00.000Z",
        },
      ],
    },
    accessToken: "token",
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    refreshUser: vi.fn(),
  });
  mockListAssistantConversations.mockResolvedValue({ items: [], total: 0 });
  mockListDeferred.mockResolvedValue({ items: [] });
  // Every test here rehydrates for real. Leaving fetchConversation
  // unimplemented — returning undefined, so the hydrate effect threw and the
  // local messages survived by accident — is precisely what let this suite
  // pass while the graph was being wiped in the browser.
  mockFetchConversation.mockResolvedValue(storedConversation());
  forgetTurnTraces();
  stubMatchMedia(true);
  mockFetchProviders.mockResolvedValue({
    default_provider: "ollama",
    default_model: "llama3.2",
    providers: [],
  });
});

describe("Graphical, page to graph", () => {
  it("sends graphical:true when the switch is on", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(true);

    renderWithInstitution(<InstructorAssistantPage />);
    await sendWithGraphicalOn(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(sentBody(fetchMock).graphical).toBe(true);
  });

  it("draws the graph under the reply", async () => {
    const user = userEvent.setup();
    stubFetch(true);

    renderWithInstitution(<InstructorAssistantPage />);
    await sendWithGraphicalOn(user);

    // The drawing itself, not just the text list beneath it.
    const graph = await screen.findByRole("img", {
      name: /How the assistant worked this out, in 4 steps/,
    });
    expect(graph.tagName.toLowerCase()).toBe("svg");
    expect(graph.querySelectorAll("circle").length).toBeGreaterThanOrEqual(4);
    expect(
      screen.getByText(/Student Two 33→30, Yerdana Maulenbay 41→38\./),
    ).toBeInTheDocument();
  });

  it("keeps the graph when the first turn rehydrates from the server", async () => {
    // The failure the instructor actually hit, and the reason every other test
    // of this feature passed while it was broken.
    //
    // A turn in a brand-new chat makes the server create the conversation. The
    // page adopts that id, which lands on ChatWindow as initialConversationId
    // changing undefined → 42, which fires the hydrate effect, which calls
    // setMessages(withWelcomeMessage(restoredMessages)) and replaces the
    // just-appended reply with the one rebuilt from messages.content. The text
    // is identical, so nothing looks like it happened — but the trace was
    // never in messages.content, so the graph silently disappears a moment
    // after it appears.
    //
    // Every one of their attempts was the first turn of a new chat, so every
    // one of them hit this.
    const user = userEvent.setup();
    stubFetch(true);
    mockFetchConversation.mockResolvedValue(storedConversation());

    renderWithInstitution(<InstructorAssistantPage />);
    await sendWithGraphicalOn(user);

    await screen.findByRole("img", { name: /in 4 steps/ });
    await waitFor(() => expect(mockFetchConversation).toHaveBeenCalledWith("token", 42));

    // Still there after the transcript is rebuilt from the server.
    await waitFor(() =>
      expect(screen.getByRole("img", { name: /in 4 steps/ })).toBeInTheDocument(),
    );
    expect(
      screen.getByText(/Student Two 33→30, Yerdana Maulenbay 41→38\./),
    ).toBeInTheDocument();
  });

  it("says so when it was asked for and nothing came back", async () => {
    // The failure mode that made this feature look broken for three rounds:
    // silence is indistinguishable from a dead toggle.
    const user = userEvent.setup();
    stubFetch(false);

    renderWithInstitution(<InstructorAssistantPage />);
    await sendWithGraphicalOn(user);

    // Wait for the turn itself to land before asserting on what hangs off it.
    // Asserting the note directly raced the send under a loaded worker pool
    // and reported "no note" when the truth was "no reply yet".
    await screen.findByText(/Subtracting 3 from 2 already-graded students/, undefined, {
      timeout: 5000,
    });
    expect(
      screen.getByText(/Graphical was on, but this turn had no steps/),
    ).toBeInTheDocument();
  });

  it("holds the reply behind the overlay, and Escape lets it out", async () => {
    // The trade the instructor asked for: a turn that answers quickly is not
    // shown quickly. It is only defensible with a way out, so both halves are
    // one test — a hold with no exit is a bug, not a feature.
    stubMatchMedia(false);
    const user = userEvent.setup();
    stubFetch(true);

    renderWithInstitution(<InstructorAssistantPage />);
    await sendWithGraphicalOn(user);

    await screen.findByRole("dialog", { name: "Working this out" });
    expect(
      screen.queryByText(/Subtracting 3 from 2 already-graded students/),
    ).not.toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(
      await screen.findByText(/Subtracting 3 from 2 already-graded students/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Skipping the animation must not cost the graph.
    expect(
      await screen.findByRole("img", { name: /in 4 steps/ }),
    ).toBeInTheDocument();
  });

  it("shows the error instead of animating when the turn fails", async () => {
    // A thirteen-second reveal of an assistant that never answered.
    stubMatchMedia(false);
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 500 })),
    );

    renderWithInstitution(<InstructorAssistantPage />);
    await sendWithGraphicalOn(user);

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("omits graphical entirely when the switch is off", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(false);

    renderWithInstitution(<InstructorAssistantPage />);
    await user.type(
      screen.getByRole("textbox", { name: "Chat message" }),
      "how many students are enrolled?",
    );
    await user.click(screen.getByRole("button", { name: /send/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(sentBody(fetchMock)).not.toHaveProperty("graphical");
    expect(
      screen.queryByText(/Graphical was on, but this turn/),
    ).not.toBeInTheDocument();
  });
});
