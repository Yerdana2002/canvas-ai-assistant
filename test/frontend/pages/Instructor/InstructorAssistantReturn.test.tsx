import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InstructorAssistantPage } from "@/pages/Instructor/InstructorAssistantPage";
import { paths } from "@/routes/paths";
import { renderWithInstitution } from "@test/utils/renderWithInstitution";

/**
 * Coming back from a handoff form.
 *
 * The assistant hands off to a real form for anything that writes to Canvas,
 * and until now that was a one-way door: the only route back opened a new
 * chat, so the thread had to be dug out of Conversation History. The forms now
 * carry the conversation id and hand it back on the way in — this is the half
 * that has to honour it.
 */

const mockUseAuth = vi.fn();
const mockListAssistantConversations = vi.hoisted(() => vi.fn());
const mockFetchConversation = vi.hoisted(() => vi.fn());
const mockListDeferred = vi.hoisted(() => vi.fn());
const mockFetchProviders = vi.hoisted(() => vi.fn());

vi.mock("@/contexts/AuthContext", async () => {
  const actual =
    await vi.importActual<typeof import("@/contexts/AuthContext")>(
      "@/contexts/AuthContext",
    );
  return { ...actual, useAuth: () => mockUseAuth() };
});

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
    sendAssistantMessage: vi.fn(),
    syncAssistantCourseContext: vi
      .fn()
      .mockResolvedValue({ conversationId: 3153, courseContext: {} }),
  };
});

vi.mock("@/services/instructorLlmProviders", async () => {
  const actual =
    await vi.importActual<typeof import("@/services/instructorLlmProviders")>(
      "@/services/instructorLlmProviders",
    );
  return { ...actual, fetchInstructorLlmProviders: mockFetchProviders };
});

beforeEach(() => {
  vi.clearAllMocks();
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
  mockFetchProviders.mockResolvedValue({
    default_provider: "ollama",
    default_model: "llama3.2",
    providers: [],
  });
  mockFetchConversation.mockResolvedValue({
    id: 3153,
    course_id: 946,
    created_at: "2026-08-11T12:08:36.000Z",
    messages: [
      {
        id: 900,
        role: "user",
        content: "message the students who scored under 50",
        created_at: "2026-08-11T12:08:36.000Z",
      },
      {
        id: 901,
        role: "assistant",
        content: JSON.stringify({
          action: "respond",
          message: "I drafted a message for 4 students.",
        }),
        created_at: "2026-08-11T12:08:39.000Z",
      },
    ],
    workflow_statuses: {},
  });
});

describe("returning to the assistant with a conversation", () => {
  it("reopens that thread rather than starting a new chat", async () => {
    renderWithInstitution(<InstructorAssistantPage />, {
      routerProps: {
        initialEntries: [
          { pathname: paths.instructor.assistant, state: { initialConversationId: 3153 } },
        ],
      },
    });

    await waitFor(() =>
      expect(mockFetchConversation).toHaveBeenCalledWith("token", 3153),
    );
    expect(
      await screen.findByText("message the students who scored under 50"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("I drafted a message for 4 students."),
    ).toBeInTheDocument();
  });

  it("still opens a fresh chat when arriving with nothing", async () => {
    // Sidebar navigation keeps its current behaviour — the instructor said
    // that part is fine as it is.
    renderWithInstitution(<InstructorAssistantPage />, {
      routerProps: { initialEntries: [paths.instructor.assistant] },
    });

    expect(
      await screen.findByText(/Hello! I'm your Canvas AI Assistant/),
    ).toBeInTheDocument();
    expect(mockFetchConversation).not.toHaveBeenCalled();
  });
});
