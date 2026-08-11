import { Route } from "lucide-react";

import { cn } from "@/lib/utils";

interface ChatGraphicalToggleProps {
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  disabled?: boolean;
}

/** Turns on recording of how the assistant reaches its answer.
 *
 * A switch rather than a button, deliberately. A ghost button that only tints
 * itself when active reads as "nothing happened" — you cannot tell an armed
 * control from an idle one at a glance, which is exactly the confusion this
 * replaced. A track-and-thumb has an unmistakable resting state in both
 * directions, and `role="switch"` gives screen readers the same certainty.
 *
 * Per-turn rather than a stored account setting, and off by default: watching
 * the working is something an instructor wants occasionally, not on every
 * message, and a turn that did not ask to be recorded runs the code it always
 * ran (see services/trace.py).
 */
export function ChatGraphicalToggle({
  isOn,
  onChange,
  disabled = false,
}: ChatGraphicalToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label="Graphical"
      disabled={disabled}
      onClick={() => onChange(!isOn)}
      title={
        isOn
          ? "Graphical is on — replies will show how they were worked out"
          : "Graphical is off"
      }
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-full px-2 text-xs font-medium transition-colors",
        "disabled:cursor-not-allowed disabled:opacity-50",
        isOn
          ? "bg-primary/10 text-primary"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Route className="size-3.5" aria-hidden="true" />
      <span>Graphical</span>
      <span
        aria-hidden="true"
        className={cn(
          "relative ml-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors",
          isOn ? "bg-primary" : "bg-muted-foreground/30",
        )}
      >
        <span
          className={cn(
            "absolute size-3 rounded-full bg-background shadow-sm transition-transform",
            isOn ? "translate-x-3.5" : "translate-x-0.5",
          )}
        />
      </span>
    </button>
  );
}
