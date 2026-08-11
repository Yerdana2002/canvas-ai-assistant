import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { ReturnToChatButton } from "@/components/common/ReturnToChatButton";
import { paths } from "@/routes/paths";

const mockNavigate = vi.hoisted(() => vi.fn());

vi.mock("react-router-dom", async () => {
  const actual =
    await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return { ...actual, useNavigate: () => mockNavigate };
});

function renderButton(conversationId?: number) {
  return render(
    <MemoryRouter>
      <ReturnToChatButton conversationId={conversationId} />
    </MemoryRouter>,
  );
}

describe("ReturnToChatButton", () => {
  it("goes back to the thread the form was opened from", async () => {
    // The whole point: the same conversation, not the assistant's front door.
    // Landing on a new chat is what forced the trip through Conversation
    // History that this button exists to remove.
    const user = userEvent.setup();
    mockNavigate.mockClear();
    renderButton(3153);

    await user.click(screen.getByRole("button", { name: "Back to chat" }));

    expect(mockNavigate).toHaveBeenCalledWith(paths.instructor.assistant, {
      state: { initialConversationId: 3153 },
    });
  });

  it("stays hidden when there is no thread to go back to", () => {
    // Reached from the sidebar or a bookmark. A button that says "back to
    // chat" and silently opens a different one reads as a lost conversation.
    renderButton(undefined);

    expect(
      screen.queryByRole("button", { name: "Back to chat" }),
    ).not.toBeInTheDocument();
  });
});
