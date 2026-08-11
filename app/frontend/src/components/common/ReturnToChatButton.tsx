import { ArrowLeft } from "lucide-react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { paths } from "@/routes/paths";

interface ReturnToChatButtonProps {
  /** The thread this form was opened from. Undefined means the instructor
   * arrived some other way — from the sidebar, a bookmark, a course page —
   * and there is no chat to go back to. */
  conversationId?: number;
  className?: string;
}

/**
 * Back to the conversation this form was opened from.
 *
 * The assistant hands off to a real form for anything that writes to Canvas,
 * which is right — the forms have the validation and the approval step. But
 * the handoff was one-way: once here, the only route back to the assistant
 * was the sidebar, which opens a new chat, so the instructor had to go to
 * Conversation History and find the thread they had been in thirty seconds
 * earlier. That is the whole reason this exists.
 *
 * Renders nothing without a conversation id. A "Back to chat" button that
 * silently starts a *different* chat is worse than no button: it looks like
 * the thread was lost.
 *
 * The id rides in navigation state, the same channel the drafts came out on
 * (see AiActionDraftLocationState), so a reload drops it — as it already
 * drops the draft this page was filled from.
 */
export function ReturnToChatButton({
  conversationId,
  className,
}: ReturnToChatButtonProps) {
  const navigate = useNavigate();

  if (conversationId === undefined) {
    return null;
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() =>
        navigate(paths.instructor.assistant, {
          state: { initialConversationId: conversationId },
        })
      }
      className={cn(
        "-ml-2 h-8 gap-1.5 self-start px-2 text-sm text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      Back to chat
    </Button>
  );
}
