import {
  formatDueDateForDisplay,
  formatDueDateForInput,
} from "@/lib/assignment-utils";
import {
  instructorChatPreviewPath,
  instructorCourseAnalyticsPath,
  instructorCourseGradesPrefillPath,
  instructorDryRunPreviewPath,
  instructorMessagesPath,
  instructorSettingsPath,
  paths,
} from "@/routes/paths";
import type {
  ActionLink,
  AssistantResponse,
  RiskMetadata,
} from "@/types/chat";

export class ChatReplyMappingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatReplyMappingError";
  }
}

function formatActionLabel(actionName: string): string {
  return actionName
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

const INTERNAL_FIELDS = new Set([
  "action",
  "local_course_id",
  "assignment_id",
  "student_id",
  "recipient_canvas_user_ids",
  "recipient_handle",
  "preview_id",
  // Delivery routing the model sets for itself, not anything the instructor
  // said. They were being read back as content — 'I have the broadcast to all
  // students "false" and the also announce to class "false"' — which is both
  // unreadable and untrue: nobody provided them, and a false flag is the
  // absence of a choice. The audience is already stated by the recipients.
  "broadcast_to_all_students",
  "also_announce_to_class",
  "delivery_mode",
]);

const CLARIFICATION_FIELD_LABELS: Record<string, string> = {
  course_name: "course",
  assignment_reference: "assignment",
  student_reference: "student",
  new_grade: "proposed grade",
  title: "assignment title",
  description: "description",
  due_date: "due date",
  due_at: "due date",
  points_possible: "possible points",
  subject: "message subject",
  body: "message body",
  feedback: "feedback",
  recipient_directives: "recipients",
};

function formatFieldLabel(field: string): string {
  const fallback = field
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
  const label = CLARIFICATION_FIELD_LABELS[field] ?? fallback;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function formatAcknowledgedField(field: string, value: string): string {
  switch (field) {
    case "course_name":
      return `the ${value} course`;
    case "assignment_reference":
      return `the assignment "${value}"`;
    case "student_reference":
      return `the student "${value}"`;
    case "new_grade":
      return `a proposed grade of ${value}`;
    case "title":
      return `the title "${value}"`;
    case "description":
      return "the description provided";
    case "due_date":
      return `the due date ${value}`;
    case "due_at":
      return `the due date ${value}`;
    case "points_possible":
      return `${value} possible points`;
    case "subject":
      return `the subject "${value}"`;
    case "body":
      return "the message body provided";
    case "feedback":
      return "the feedback provided";
    default:
      return `the ${formatFieldLabel(field).toLowerCase()} "${value}"`;
  }
}

function joinAcknowledgements(
  fields: Array<{ field: string; value: string }>,
): string {
  const phrases = fields.map(({ field, value }) =>
    formatAcknowledgedField(field, value),
  );
  if (phrases.length <= 1) return phrases[0] ?? "";
  if (phrases.length === 2) return `${phrases[0]} and ${phrases[1]}`;
  return `${phrases.slice(0, -1).join(", ")}, and ${phrases.at(-1)}`;
}

function formatClarificationQuestion(question: string): string {
  // Only replace schema-shaped snake_case tokens. Rewriting ordinary words
  // such as "title", "subject", or "body" corrupts otherwise natural LLM
  // prose (and can assign the wrong workflow-specific label).
  const internalFieldKeys = Object.keys(CLARIFICATION_FIELD_LABELS).filter(
    (field) => field.includes("_"),
  );
  const internalFieldPattern = new RegExp(
    `\\b(?:${internalFieldKeys.join("|")})\\b`,
    "g",
  );
  const normalizedQuestion = question.replace(
    internalFieldPattern,
    (field) => CLARIFICATION_FIELD_LABELS[field] ?? field,
  );
  const fields = question
    .replace(/[.!?]+$/, "")
    .split(",")
    .map((field) => field.trim())
    .filter((field) => CLARIFICATION_FIELD_LABELS[field]);
  const rawFieldCount = question.replace(/[.!?]+$/, "").split(",").length;
  if (fields.length >= 1 && fields.length === rawFieldCount) {
    const labels = fields.map((field) => CLARIFICATION_FIELD_LABELS[field]);
    const requested =
      labels.length === 1
        ? labels[0]
        : labels.length === 2
          ? `${labels[0]} and ${labels[1]}`
          : `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1)}`;
    return `I still need the ${requested}.`;
  }
  return normalizedQuestion;
}

function formatSafeValue(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `${value.length} item${value.length === 1 ? "" : "s"}`;
  }
  return undefined;
}

function readableFields(
  value: unknown,
  excludedFields: ReadonlySet<string> = new Set(),
): Array<{ label: string; value: string }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }

  return Object.entries(value as Record<string, unknown>)
    .filter(
      ([field]) => !INTERNAL_FIELDS.has(field) && !excludedFields.has(field),
    )
    .flatMap(([field, fieldValue]) => {
      const formatted = formatSafeValue(fieldValue);
      return formatted
        ? [{ label: formatFieldLabel(field), value: formatted }]
        : [];
    });
}

function readNumberArray(value: unknown): number[] | undefined {
  // Backend JSON can arrive from persisted transcripts too, so tolerate
  // numeric strings while still dropping malformed ids before building links.
  if (!Array.isArray(value)) {
    return undefined;
  }

  const numbers = value
    .map((entry) => (typeof entry === "number" ? entry : Number(entry)))
    .filter((entry) => Number.isFinite(entry));
  return numbers.length > 0 ? numbers : undefined;
}

function readStringSet(value: unknown): ReadonlySet<string> {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.filter((entry): entry is string => typeof entry === "string"));
}

function readNumber(value: unknown): number | undefined {
  if (value == null || value === "") {
    return undefined;
  }
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function analyticsExplanation(
  fallbackMessage: string | undefined,
  summary: string | undefined,
): string | undefined {
  // Content already carries the scannable list/summary. Only keep an
  // explanation card when the model added distinct prose on top.
  if (!fallbackMessage || !fallbackMessage.trim()) {
    return undefined;
  }
  if (summary && fallbackMessage.trim() === summary.trim()) {
    return undefined;
  }
  return fallbackMessage;
}

/** "4 missing and 3 late" from the backend's per-category counts.
 *
 * Rendered alongside a combined result so a union is visibly a union. A zero
 * side is kept ("4 missing and 0 late") for the same reason the backend keeps
 * it: dropping it makes a real union look like a single-category answer. */
function readStatusBreakdown(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const parts = Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number")
    .map(([status, count]) => `${count} ${status}`);
  return parts.length ? parts.join(" and ") : undefined;
}

function buildAnalyticsPrimaryLink(
  courseId: number | undefined,
  options?: {
    status?: string;
    assignmentId?: number;
  },
): ActionLink | undefined {
  if (courseId == null) {
    return undefined;
  }
  const params = new URLSearchParams();
  if (options?.status === "missing" || options?.status === "late") {
    params.set("status", options.status);
  }
  if (options?.assignmentId != null) {
    params.set("assignmentId", String(options.assignmentId));
  }
  const query = params.toString();
  return {
    label: "Open course analytics",
    href: `${instructorCourseAnalyticsPath(courseId)}${query ? `?${query}` : ""}`,
  };
}

function buildStructuredAnalyticsResponse(
  analytics: Record<string, unknown>,
  fallbackMessage?: string,
): AssistantResponse | undefined {
  const action = readString(analytics.action);
  const courseId = readNumber(analytics.local_course_id);
  const courseName = readString(analytics.course_name) ?? "this course";
  const assignmentName =
    readString(analytics.assignment_name) ?? "this assignment";
  const assignmentId = readNumber(analytics.assignment_id);
  const summary = readString(analytics.summary);
  // formatDueDateForDisplay(null) returns "No due date" — only format when a
  // real due timestamp is present so we don't render "Due: No due date".
  const rawDue =
    readString(analytics.due_at) ?? readString(analytics.due_date);
  const dueLabel = rawDue ? formatDueDateForDisplay(rawDue) : undefined;

  if (action === "resolve_missing_submissions") {
    const status = readString(analytics.status) ?? "missing";
    const count = readNumber(analytics.count) ?? 0;
    const sample = Array.isArray(analytics.sample)
      ? analytics.sample.filter(
          (entry): entry is string =>
            typeof entry === "string" && entry.trim().length > 0,
        )
      : [];
    // "missing_late" is the union of both categories, requested when the
    // instructor asks about missing AND late at once. It must never render as
    // plain "missing" — that would present a combined group as one category.
    const combined = status === "missing_late";
    const verb = combined
      ? "missing or submitted late"
      : status === "late"
        ? "submitted late"
        : "missing";
    const lines: string[] = [`${assignmentName} · ${courseName}`];
    if (dueLabel) {
      lines.push(`Due: ${dueLabel}`);
    }

    if (count === 0) {
      // Prefer the backend summary so zero-state wording stays in one place.
      lines.push(
        summary ??
          (combined
            ? `No active students are missing this assignment or submitted it late.`
            : status === "late"
              ? `No active students submitted this assignment late.`
              : `No active students are missing this assignment.`),
      );
    } else {
      lines.push(`${count} student${count === 1 ? "" : "s"} ${verb}:`);
      const breakdown = readStatusBreakdown(analytics.status_counts);
      if (combined && breakdown) {
        lines.push(`(${breakdown} — one combined group)`);
      }
      for (const name of sample) {
        lines.push(`- ${name}`);
      }
      // sample is capped server-side (_RESOLVED_SET_SAMPLE_SIZE); the
      // analytics deep-link below is the path to the full roster.
      if (count > sample.length) {
        lines.push(`- …and ${count - sample.length} more`);
      }
    }

    const primaryLink = buildAnalyticsPrimaryLink(courseId, {
      status,
      assignmentId,
    });

    return {
      content: lines.join("\n"),
      explanation: analyticsExplanation(fallbackMessage, summary),
      interpretedAction: primaryLink
        ? {
            action: combined
              ? "Missing or late submissions"
              : status === "late"
                ? "Late submissions"
                : "Missing submissions",
            course: courseName,
            affectedStudents: `${count} student${count === 1 ? "" : "s"}`,
            primaryLink,
          }
        : undefined,
    };
  }

  if (action === "resolve_score_range") {
    const count = readNumber(analytics.count) ?? 0;
    const rangeLabel = readString(analytics.range_label) ?? "that range";
    // The reading the server settled on ("Read as 70-90 percent — the
    // assignment is out of 50 points, so 70-90 points isn't a possible
    // score"). Always rendered: a percent-vs-points auto-pick the instructor
    // can't see is one they can't correct before messaging the group.
    const basisExplanation = readString(analytics.basis_explanation);
    const sample = Array.isArray(analytics.sample)
      ? analytics.sample.filter(
          (entry): entry is string =>
            typeof entry === "string" && entry.trim().length > 0,
        )
      : [];
    const lines: string[] = [`${assignmentName} · ${courseName}`];

    if (count === 0) {
      lines.push(`No active students scored ${rangeLabel}.`);
    } else {
      lines.push(
        `${count} student${count === 1 ? "" : "s"} scored ${rangeLabel}:`,
      );
      for (const name of sample) {
        lines.push(`- ${name}`);
      }
      if (count > sample.length) {
        lines.push(`- …and ${count - sample.length} more`);
      }
    }
    if (basisExplanation) {
      lines.push(basisExplanation);
    }

    // No status deep-link: the analytics page filters by submission status,
    // which a score band is orthogonal to. Linking with no filter would
    // present the whole roster as if it were the matched group.
    const primaryLink = buildAnalyticsPrimaryLink(courseId, { assignmentId });

    return {
      content: lines.join("\n"),
      explanation: analyticsExplanation(fallbackMessage, summary),
      interpretedAction: primaryLink
        ? {
            action: `Students scoring ${rangeLabel}`,
            course: courseName,
            affectedStudents: `${count} student${count === 1 ? "" : "s"}`,
            primaryLink,
          }
        : undefined,
    };
  }

  if (action === "find_assignment_by_submission_rate") {
    const matched = analytics.matched === true;
    const rate = readNumber(analytics.submission_rate_percent);
    const lines: string[] = [`Submission-rate analytics · ${courseName}`];

    if (!matched) {
      lines.push(
        summary ??
          "No matching assignment is available for this analytics request.",
      );
    } else {
      lines.push(`Assignment: ${assignmentName}`);
      if (rate != null) {
        lines.push(`Submission rate: ${rate}%`);
      }
      if (dueLabel) {
        lines.push(`Due: ${dueLabel}`);
      }
    }

    const primaryLink = buildAnalyticsPrimaryLink(courseId, { assignmentId });

    return {
      content: lines.join("\n"),
      explanation: analyticsExplanation(fallbackMessage, summary),
      interpretedAction: primaryLink
        ? {
            action: "Assignment analytics",
            course: courseName,
            affectedStudents: matched
              ? rate != null
                ? `${rate}% submitted`
                : "—"
              : "No match",
            primaryLink,
          }
        : undefined,
    };
  }

  return undefined;
}

// "+2" / "-3" — an adjustment, not a grade. Mirrors parse_grade_delta in
// chat.py, which is the definition this has to agree with.
const relativeGradePattern = /^[+-]\s*\d+(?:\.\d+)?$/;

/** A grade value, or nothing when it is a relative adjustment.
 *
 * new_grade carries the instructor's literal words, and for "bump them by 2"
 * that is "+2". Every grade box downstream takes an absolute value — the
 * Grades tab's own validator rejects a leading sign outright, so prefilling
 * one does not merely look wrong, it disables Preview and dead-ends the
 * workflow the handoff existed to start.
 *
 * The adjustment is not lost by dropping it here: the server already resolved
 * it into a real per-student target against each student's actual score, and
 * those are what the page fills in. This only stops the instructor's shorthand
 * being pasted somewhere it cannot mean anything.
 */
function absoluteGradeOnly(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return relativeGradePattern.test(value.trim()) ? undefined : value;
}

function buildGradeHandoffAction(
  handoff: Record<string, unknown> | undefined,
  conversationId?: number,
): AssistantResponse["interpretedAction"] | undefined {
  // update_grade no longer renders as a chat approval card. The resolver still
  // does the hard work, but the action card opens the dedicated Grades tab so
  // instructors see the same preview, warnings, and typed approval every time.
  if (!handoff) {
    return undefined;
  }

  const courseId =
    typeof handoff.local_course_id === "number"
      ? handoff.local_course_id
      : undefined;
  const assignmentId =
    typeof handoff.assignment_id === "number" ? handoff.assignment_id : undefined;
  if (courseId === undefined || assignmentId === undefined) {
    // A half-shaped handoff is safer as plain assistant text than as a broken
    // navigation button to the wrong course or assignment.
    return undefined;
  }

  const studentIds = readNumberArray(handoff.student_ids);
  const feedback = readString(handoff.feedback);
  // A relative request resolves to a different target per student, so
  // new_grade holds the instructor's literal "+5" and must NOT be prefilled
  // as everyone's grade — that would set the whole class to 5.
  const studentGrades = Array.isArray(handoff.student_grades)
    ? (handoff.student_grades as Array<Record<string, unknown>>)
        .map((row): [number, string] | undefined => {
          const id = readNumber(row.user_id);
          const grade = readString(row.new_grade);
          return id !== undefined && grade ? [id, grade] : undefined;
        })
        .filter((entry): entry is [number, string] => entry !== undefined)
    : undefined;
  return {
    action: "Update Grade",
    course: readString(handoff.course_name) ?? "Active course",
    affectedStudents:
      typeof handoff.student_count === "number"
        ? `${handoff.student_count} student${handoff.student_count === 1 ? "" : "s"}`
        : studentIds
          ? `${studentIds.length} student${studentIds.length === 1 ? "" : "s"}`
          : "Selected students",
    primaryLink: {
      label: "Open Grades tab",
      href: instructorCourseGradesPrefillPath(courseId, {
        assignmentId,
        studentIds,
        grade: studentGrades?.length
          ? undefined
          : absoluteGradeOnly(readString(handoff.new_grade)),
        studentGrades,
        feedback,
        conversationId,
      }),
    },
  };
}

function buildGradeClarifyHandoffAction(
  partialPlan: Record<string, unknown> | undefined,
): AssistantResponse["interpretedAction"] | undefined {
  if (!partialPlan || partialPlan.action !== "update_grade") {
    return undefined;
  }

  const courseId = readNumber(partialPlan.local_course_id);
  if (courseId === undefined) {
    return undefined;
  }

  const hasGradeManagementSignal =
    readString(partialPlan.new_grade) !== undefined ||
    readNumber(partialPlan.assignment_id) !== undefined ||
    readString(partialPlan.assignment_reference) !== undefined ||
    readString(partialPlan.submission_reference) !== undefined;

  if (!hasGradeManagementSignal) {
    // "Feedback" alone can mean assignment feedback or a private message.
    // Keep those turns as clarify text until the user picks the surface.
    return undefined;
  }

  const studentId = readNumber(partialPlan.student_id);
  const studentIds =
    readNumberArray(partialPlan.student_ids) ??
    (studentId !== undefined ? [studentId] : undefined);
  const feedback = readString(partialPlan.feedback);

  return {
    action: "Update Grade",
    course: readString(partialPlan.course_name) ?? "Active course",
    affectedStudents: studentIds
      ? `${studentIds.length} student${studentIds.length === 1 ? "" : "s"}`
      : "Course-wide",
    primaryLink: {
      label: "Open Grades tab",
      href: instructorCourseGradesPrefillPath(courseId, {
        assignmentId: readNumber(partialPlan.assignment_id),
        studentIds,
        // A clarify has resolved no per-student targets, so there is nothing
        // here to guard the way the handoff above guards itself — this is the
        // path a "+2" actually reached the box through.
        grade: absoluteGradeOnly(readString(partialPlan.new_grade)),
        feedback,
      }),
    },
  };
}

function buildInterpretedAction(
  proposed: Record<string, unknown> | undefined,
  previewMetadata: Record<string, unknown> | undefined,
  conversationId?: number,
  pendingMessageId?: number,
  timeZone?: string,
): AssistantResponse["interpretedAction"] | undefined {
  if (!proposed) {
    return undefined;
  }

  const actionName = readString(proposed.action) ?? "Workflow";
  const courseId =
    typeof proposed.local_course_id === "number"
      ? proposed.local_course_id
      : undefined;
  // Never fall back to showing courseId itself — it's the internal local DB
  // row id, not anything the instructor recognizes as a course identifier.
  const courseLabel =
    readString(previewMetadata?.course_name) ??
    readString(previewMetadata?.course) ??
    "Active course";

  const audience = previewMetadata?.audience as
    | Record<string, unknown>
    | undefined;
  const recipientIds = proposed.recipient_canvas_user_ids;
  const affectedStudents =
    audience?.scope === "entire_class"
      ? "Entire class"
      : Array.isArray(recipientIds)
        ? `${recipientIds.length} students`
        : "Course-wide";

  const previewId =
    readString(proposed.preview_id) ?? readString(previewMetadata?.preview_id);

  const interpretedAction: NonNullable<AssistantResponse["interpretedAction"]> = {
    action: formatActionLabel(actionName),
    course: courseLabel,
    affectedStudents,
    risk: readRiskMetadata(previewMetadata?.risk_metadata),
    technicalDetails: [
      { label: "Action type", value: formatActionLabel(actionName) },
      ...(readString(previewMetadata?.risk_level)
        ? [{ label: "Risk level", value: readString(previewMetadata?.risk_level)! }]
        : []),
      ...(typeof previewMetadata?.reversible === "boolean"
        ? [
            {
              label: "Reversible",
              value: previewMetadata.reversible ? "Yes" : "No",
            },
          ]
        : []),
    ],
  };

  if (conversationId !== undefined && pendingMessageId !== undefined) {
    interpretedAction.primaryLink = {
      label: "Review preview",
      href: instructorChatPreviewPath(conversationId, pendingMessageId),
    };
  } else if (previewId) {
    interpretedAction.previewId = previewId;
    interpretedAction.primaryLink = {
      label: "Preview workflow",
      href: instructorDryRunPreviewPath(previewId),
    };
  }

  if (actionName === "create_assignment") {
    interpretedAction.secondaryLink = {
      label: "Edit assignment details",
      href: paths.instructor.assignmentCreate,
      state: {
        returnTo: paths.instructor.assistant,
        aiAssignmentDraft: {
          courseId,
          name: readString(proposed.title),
          description: readString(proposed.description),
          dueDate: readString(proposed.due_date)
            ? formatDueDateForInput(readString(proposed.due_date)!, timeZone)
            : undefined,
          pointsPossible: readNumber(proposed.points_possible) ?? null,
          // Seeds the same describe-step generator the "+ Create Assignment"
          // button uses, so a chat-initiated assignment gets a written-out
          // description instead of the one-liner the chat extracted (#15).
          // Title + description only: the raw chat message also carries
          // points/due-date instructions the assistant has already resolved
          // into their own fields, and re-feeding those makes the generator
          // re-answer them and fight the values it just set.
          prompt: buildAssignmentGenerationPrompt(proposed),
          // Lets the create page close out the pending Workflow this
          // preview opened, so approving in the form audits the write
          // instead of leaving chat history stuck on "pending".
          conversationId,
          pendingMessageId,
        },
      },
    };
  }

  if (courseId != null && actionName.includes("submission")) {
    interpretedAction.primaryLink = {
      label: "Open course analytics",
      href: instructorCourseAnalyticsPath(courseId),
    };
  }

  return interpretedAction;
}

/** Composes the describe-step prompt for a chat-initiated assignment.
 * Undefined when there's nothing to work from, which leaves the create page
 * on its existing behaviour rather than calling the generator with an empty
 * string. */
export function buildAssignmentGenerationPrompt(
  proposed: Record<string, unknown>,
): string | undefined {
  const title = readString(proposed.title)?.trim();
  const description = readString(proposed.description)?.trim();

  if (title && description) {
    // Trailing period keeps the two from running together when the title
    // has no punctuation of its own.
    return /[.!?]$/.test(title)
      ? `${title} ${description}`
      : `${title}. ${description}`;
  }
  return title || description || undefined;
}

/** Fallback describe-step prompt for quiz handoffs that predate
 * `generation_prompt` (raw utterance). Prefer the backend-stamped full
 * utterance when present so title≠topic cases follow the body (#1512). */
export function buildQuizGenerationPrompt(
  proposed: Record<string, unknown>,
): string | undefined {
  return (
    readString(proposed.generation_prompt)?.trim() ||
    buildAssignmentGenerationPrompt(proposed)
  );
}

function readRiskMetadata(value: unknown): RiskMetadata | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as Partial<RiskMetadata>;
  if (
    (record.risk_level === "low" ||
      record.risk_level === "medium" ||
      record.risk_level === "high") &&
    record.confirmation_requirement &&
    typeof record.confirmation_requirement === "object"
  ) {
    return record as RiskMetadata;
  }
  return undefined;
}

function buildQuizCreateDraftState(
  proposed: Record<string, unknown>,
  conversationId?: number,
  timeZone?: string,
): Record<string, unknown> {
  const questions = Array.isArray(proposed.questions)
    ? proposed.questions.map((question) => {
        const record = question as Record<string, unknown>;
        return {
          questionText: readString(record.question_text) ?? "",
          questionType:
            (readString(record.question_type) as
              | "multiple_choice_question"
              | "true_false_question"
              | "short_answer_question"
              | "essay_question") ?? "essay_question",
          pointsPossible: readNumber(record.points_possible) ?? 1,
          answers: Array.isArray(record.answers)
            ? (record.answers as Array<{ text: string; weight: number }>)
            : [],
        };
      })
    : [];

  return {
    returnTo: paths.instructor.assistant,
    aiQuizDraft: {
      courseId:
        typeof proposed.local_course_id === "number"
          ? proposed.local_course_id
          : undefined,
      name: readString(proposed.title),
      description: readString(proposed.description),
      dueDate: readString(proposed.due_date)
        ? formatDueDateForInput(readString(proposed.due_date)!, timeZone)
        : undefined,
      pointsPossible: readNumber(proposed.points_possible),
      allowedAttempts: readNumber(proposed.allowed_attempts),
      timeLimit: readNumber(proposed.time_limit),
      quizEngine:
        proposed.quiz_engine === "new_quizzes" ? "new_quizzes" : "classic",
      questionBankGroups: Array.isArray(proposed.question_bank_groups)
        ? proposed.question_bank_groups.map((group) => {
            const record = group as Record<string, unknown>;
            return {
              bankId: Number(record.bank_id),
              bankName: readString(record.bank_name) ?? "Question bank",
              pickCount: Number(record.pick_count),
              questionPoints: Number(record.question_points),
            };
          })
        : [],
      questions,
      // Prefer the raw utterance stamped by chat (#1512); fall back to a
      // title+description join for older history messages.
      prompt: buildQuizGenerationPrompt(proposed),
      conversationId,
    },
  };
}

function buildQuizCreateNavigateTo(
  draftState: Record<string, unknown>,
): NonNullable<AssistantResponse["navigateTo"]> {
  return {
    path: paths.instructor.quizCreate,
    state: draftState,
  };
}

function buildMessageDraftState(
  proposed: Record<string, unknown>,
  previewMetadata: Record<string, unknown> | undefined,
  conversationId?: number,
): Record<string, unknown> {
  const recipientIds = Array.isArray(proposed.recipient_canvas_user_ids)
    ? proposed.recipient_canvas_user_ids
        .map((id) => String(id))
        .filter((id) => id.length > 0)
    : undefined;

  return {
    returnTo: paths.instructor.assistant,
    aiMessageDraft: {
      subject: readString(proposed.subject),
      body: readString(proposed.body),
      prompt: readString(previewMetadata?.summary),
      courseId:
        typeof proposed.local_course_id === "number"
          ? proposed.local_course_id
          : undefined,
      recipientIds,
      deliveryMode:
        readString(proposed.delivery_mode) === "private_message" ||
        (recipientIds?.length ?? 0) > 0
          ? "private_message"
          : "announcement",
      conversationId,
    },
  };
}

function buildMessageDraftFormAction(
  proposed: Record<string, unknown>,
  previewMetadata: Record<string, unknown> | undefined,
  conversationId?: number,
): NonNullable<AssistantResponse["interpretedAction"]> {
  const courseLabel =
    readString(previewMetadata?.course_name) ??
    readString(previewMetadata?.course) ??
    "Active course";
  const draftState = buildMessageDraftState(
    proposed,
    previewMetadata,
    conversationId,
  );

  return {
    action: "Send Message",
    course: courseLabel,
    affectedStudents: Array.isArray(proposed.recipient_canvas_user_ids)
      ? `${proposed.recipient_canvas_user_ids.length} students`
      : "Course-wide",
    technicalDetails: [
      { label: "Action type", value: "Send Message" },
      ...(readString(previewMetadata?.risk_level)
        ? [{ label: "Risk level", value: readString(previewMetadata?.risk_level)! }]
        : []),
      ...(typeof previewMetadata?.reversible === "boolean"
        ? [
            {
              label: "Reversible",
              value: previewMetadata.reversible ? "Yes" : "No",
            },
          ]
        : []),
    ],
    primaryLink: {
      label: "Open message draft",
      href: instructorMessagesPath({ tab: "compose" }),
      state: draftState,
    },
  };
}

function buildFeedbackDraftNavigateTo(
  proposed: Record<string, unknown>,
  conversationId?: number,
): NonNullable<AssistantResponse["navigateTo"]> {
  const assignmentName =
    readString(proposed.assignment_reference) ?? "Assignment";
  const studentName = readString(proposed.student_reference) ?? "Student";

  return {
    path: paths.instructor.feedbackCreate,
    state: {
      returnTo: paths.instructor.assistant,
      aiFeedbackDraft: {
        courseId:
          typeof proposed.local_course_id === "number"
            ? proposed.local_course_id
            : undefined,
        assignmentId:
          typeof proposed.assignment_id === "number"
            ? proposed.assignment_id
            : undefined,
        studentId:
          typeof proposed.student_id === "number"
            ? proposed.student_id
            : undefined,
        assignmentName,
        studentName,
        // Same reason as the Grades tab: the feedback form's grade field is
        // required and validated as an absolute value, so a "+2" seeded here
        // fails its own schema on arrival.
        newGrade: absoluteGradeOnly(readString(proposed.new_grade)),
        feedback: readString(proposed.feedback),
        conversationId,
      },
    },
  };
}

function buildQuizCreateFormAction(
  proposed: Record<string, unknown>,
  previewMetadata: Record<string, unknown> | undefined,
  draftState: Record<string, unknown>,
): NonNullable<AssistantResponse["interpretedAction"]> {
  const courseLabel =
    readString(previewMetadata?.course_name) ??
    readString(previewMetadata?.course) ??
    "Active course";
  return {
    action: "Create Quiz",
    course: courseLabel,
    affectedStudents: "Course-wide",
    risk: readRiskMetadata(previewMetadata?.risk_metadata),
    technicalDetails: [
      { label: "Action type", value: "Create Quiz" },
      ...(readString(previewMetadata?.risk_level)
        ? [{ label: "Risk level", value: readString(previewMetadata?.risk_level)! }]
        : []),
      ...(typeof previewMetadata?.reversible === "boolean"
        ? [
            {
              label: "Reversible",
              value: previewMetadata.reversible ? "Yes" : "No",
            },
          ]
        : []),
      {
        label: "Quiz engine",
        value:
          proposed.quiz_engine === "new_quizzes"
            ? "New Quizzes"
            : "Classic Quizzes",
      },
    ],
    primaryLink: {
      label: "Open quiz creation form",
      href: paths.instructor.quizCreate,
      state: draftState,
    },
  };
}

/** Claim types the backend found in this reply that no Canvas read backs.
 * Absent whenever every claim checks out, so this stays quiet on ordinary
 * replies rather than crying wolf until instructors tune it out. */
function readUnverifiedClaims(
  reply: Record<string, unknown>,
): string[] | undefined {
  const claims = reply.unverified_claims;
  if (!Array.isArray(claims) || claims.length === 0) {
    return undefined;
  }
  const names = claims.filter((claim): claim is string => typeof claim === "string");
  return names.length > 0 ? names : undefined;
}

export function mapChatReplyToAssistantResponse(
  reply: Record<string, unknown>,
  isError: boolean,
  conversationId?: number,
  timeZone?: string,
): AssistantResponse {
  const mapped = mapReplyBody(reply, isError, conversationId, timeZone);
  const unverifiedClaims = readUnverifiedClaims(reply);
  const resolvedCourse = readResolvedCourse(reply);
  // Read here rather than inside any one branch of mapReplyBody. It used to
  // be computed under `if (reply.intent_preview)`, which was true while a
  // grouped send_message was the only thing that produced extras. An action
  // plan produces them for any shape — "message them, then bump the grades"
  // ends on a grade handoff, which is a plain respond — and under the old
  // placement every card after the first was parsed by the backend, persisted,
  // returned, and then silently dropped by the client.
  const additionalPreviews = readAdditionalPreviews(reply, conversationId);
  return {
    ...mapped,
    ...(additionalPreviews ? { additionalPreviews } : {}),
    ...(unverifiedClaims ? { unverifiedClaims } : {}),
    ...(resolvedCourse ? { resolvedCourse } : {}),
  };
}

/** Every extra card this one turn produced, each shaped like a whole reply.
 *
 * Entries are mapped by the same reader as the primary, so a plan step renders
 * exactly as it would have on a turn of its own. The backend flattens before
 * sending, so an entry never carries extras of its own and this never
 * recurses more than one level. */
function readAdditionalPreviews(
  reply: Record<string, unknown>,
  conversationId?: number,
): AssistantResponse[] | undefined {
  if (!Array.isArray(reply.additional_previews)) {
    return undefined;
  }
  const entries = reply.additional_previews as Record<string, unknown>[];
  if (entries.length === 0) {
    return undefined;
  }
  return entries.map((entry) =>
    mapChatReplyToAssistantResponse(entry, false, conversationId),
  );
}

/** The course the backend settled on for this turn.
 *
 * chat.py injects local_course_id into the proposed action itself
 * (_inject_course_into_envelope) after resolving it from the message, so this
 * is the resolved course rather than whatever the client had selected — the
 * two differ exactly when the instructor named a course in the message. */
function readResolvedCourse(
  reply: Record<string, unknown>,
): AssistantResponse["resolvedCourse"] {
  const proposed = reply.proposed_action as Record<string, unknown> | undefined;
  const localCourseId = proposed?.local_course_id;
  if (typeof localCourseId !== "number") {
    return undefined;
  }

  const previewMetadata = reply.preview_metadata as
    | Record<string, unknown>
    | undefined;
  const courseName =
    readString(previewMetadata?.course_name) ??
    readString(previewMetadata?.course);

  return { localCourseId, ...(courseName ? { courseName } : {}) };
}

function mapReplyBody(
  reply: Record<string, unknown>,
  isError: boolean,
  conversationId?: number,
  timeZone?: string,
): AssistantResponse {
  if (isError || reply.error) {
    const requiresCanvasToken = reply.requires_canvas_token === true;
    const deferredRequestId =
      typeof reply.deferred_request_id === "number"
        ? reply.deferred_request_id
        : undefined;
    const content =
      readString(reply.error) ??
      "The assistant is temporarily unavailable. Please try again.";

    if (requiresCanvasToken) {
      return {
        content,
        explanation:
          "You are in limited mode until Canvas is connected. Saved requests can be resumed after connecting.",
        requiresCanvasToken: true,
        deferredRequestId,
        interpretedAction: {
          action: "Connect Canvas",
          course: "Limited mode",
          affectedStudents: "—",
          primaryLink: {
            label: "Connect Canvas in Settings",
            href: instructorSettingsPath("canvas"),
          },
        },
      };
    }

    return { content };
  }

  if (reply.intent_preview) {
    const proposed = reply.proposed_action as Record<string, unknown> | undefined;
    const previewMetadata = reply.preview_metadata as
      | Record<string, unknown>
      | undefined;
    const pendingMessageId =
      typeof reply.pending_message_id === "number"
        ? reply.pending_message_id
        : undefined;

    // Whether this turn produced more than one card. The entries themselves
    // are mapped once, at the single exit point in
    // mapChatReplyToAssistantResponse — only the count is needed here, to
    // decide whether there is a single destination worth naming.
    const extraCardCount = Array.isArray(reply.additional_previews)
      ? reply.additional_previews.length
      : 0;

    // Quiz creation redirects to the dedicated form on live turns, and also
    // keeps an "Open quiz creation form" button so reopening chat history
    // can return to the seeded form without a confirmable preview panel.
    if (proposed?.action === "create_quiz") {
      const quizDraftState = buildQuizCreateDraftState(
        proposed,
        conversationId,
        timeZone,
      );
      return {
        content:
          readString(reply.summary) ??
          "I prepared a quiz draft — open the form to review it.",
        explanation:
          "Quiz creation happens in the dedicated form so the write is reviewed once and recorded in workflow history.",
        autoNavigate: false,
        navigateTo: buildQuizCreateNavigateTo(quizDraftState),
        interpretedAction: buildQuizCreateFormAction(
          proposed,
          previewMetadata,
          quizDraftState,
        ),
      };
    }

    // send_message hands off to the Messages compose form, but on the
    // instructor's click rather than by yanking them out of chat.
    //
    // navigateTo still names the destination — toAssistantMessageResult and
    // mapConversationToChatMessages both read it to recognise a form handoff,
    // and it seeds the button's target — while autoNavigate: false leaves the
    // move to the "Open message draft" button on the card. Being redirected
    // mid-conversation ends the thread you were in: there is no way back to
    // keep refining the draft with the assistant, or to ask it for anything
    // else, which is the whole reason for drafting in chat. Same shape as
    // create_quiz above.
    //
    // A grouped turn has no single destination at all: navigating could only
    // open one of the drafts and the others would be left with nothing
    // pointing at them, so each row keeps its own button instead.
    if (proposed?.action === "send_message") {
      const isGrouped = extraCardCount > 0;
      return {
        content:
          readString(reply.summary) ??
          "I prepared a message draft — open it to review and send.",
        explanation:
          "Messages are drafted and sent in the Messages tab so the write is reviewed once and recorded in workflow history.",
        autoNavigate: false,
        ...(isGrouped
          ? {}
          : {
              navigateTo: {
                path: instructorMessagesPath({ tab: "compose" }),
                state: buildMessageDraftState(
                  proposed,
                  previewMetadata,
                  conversationId,
                ),
              },
            }),
        interpretedAction: buildMessageDraftFormAction(
          proposed,
          previewMetadata,
          conversationId,
        ),
      };
    }

    // update_grade redirects to the dedicated feedback form.
    if (proposed?.action === "update_grade") {
      return {
        content:
          readString(reply.summary) ??
          "Opening the feedback form with your draft…",
        explanation:
          "Feedback is posted in the dedicated form so the write is reviewed once and recorded in workflow history.",
        navigateTo: buildFeedbackDraftNavigateTo(proposed, conversationId),
      };
    }

    return {
      content:
        readString(reply.summary) ??
        "I prepared an action for your review. Confirm when you are ready to execute it.",
      explanation:
        "Review the proposed action below. Destructive or write actions require your approval before anything is sent to Canvas.",
      interpretedAction: buildInterpretedAction(
        proposed,
        previewMetadata,
        conversationId,
        pendingMessageId,
        timeZone,
      ),
      pendingMessageId,
    };
  }

  if (reply.cancelled) {
    return {
      content:
        readString(reply.message) ?? "Cancelled — no changes were made.",
    };
  }

  if (reply.action === "clarify" || reply.clarify) {
    const unresolvedFields = readStringSet(reply.unresolved_fields);
    const partialPlan =
      reply.partial_plan && typeof reply.partial_plan === "object"
        ? (reply.partial_plan as Record<string, unknown>)
        : {};
    const displayExcludedFields = new Set(unresolvedFields);
    const acknowledgedFields = readableFields(
      partialPlan,
      displayExcludedFields,
    );
    const acknowledgedEntries =
      Object.keys(partialPlan).length > 0
        ? Object.entries(partialPlan)
            .filter(
              ([field]) =>
                !INTERNAL_FIELDS.has(field) &&
                !displayExcludedFields.has(field),
            )
            .flatMap(([field, value]) => {
              const formatted = formatSafeValue(value);
              return formatted ? [{ field, value: formatted }] : [];
            })
        : [];
    const acknowledgedText = joinAcknowledgements(acknowledgedEntries);
    // Look through a trailing quote before deciding the sentence needs a
    // period. Acknowledgements now quote their values, so a value that ends
    // in its own full stop arrives here as `the title "...explanation."` --
    // matching only /[.!?]$/ would see the quote, miss the stop, and produce
    // `explanation.".`
    const acknowledgement =
      acknowledgedFields.length > 0
        ? `I have ${acknowledgedText}${/[.!?]["']?$/.test(acknowledgedText) ? " " : ". "}`
        : "";
    const question = formatClarificationQuestion(
      readString(reply.question) ??
        "Could you share a bit more detail so I can help?",
    );
    const interpretedAction = buildGradeClarifyHandoffAction(
      partialPlan,
    );
    if (interpretedAction) {
      return {
        content: `${acknowledgement}${question}`,
        acknowledgedFields,
        interpretedAction,
      };
    }
    return {
      content: `${acknowledgement}${question}`,
      acknowledgedFields,
    };
  }

  if (reply.action === "out_of_scope" || reply.out_of_scope) {
    return {
      content:
        readString(reply.message) ??
        "That request is outside what I can help with in Canvas.",
      explanation: readString(reply.detail),
      safetyBlocked: true,
      safetyMessage: readString(reply.detail),
    };
  }

  if (reply.action === "respond") {
    const gradeHandoff = buildGradeHandoffAction(
      reply.grade_handoff as Record<string, unknown> | undefined,
      conversationId,
    );
    if (gradeHandoff) {
      return {
        content: readString(reply.message) ?? "Here's what I found.",
        interpretedAction: gradeHandoff,
      };
    }
    const structured = reply.structured_analytics;
    if (structured && typeof structured === "object") {
      const analyticsResponse = buildStructuredAnalyticsResponse(
        structured as Record<string, unknown>,
        readString(reply.message),
      );
      if (analyticsResponse) {
        return analyticsResponse;
      }
    }
    return {
      content: readString(reply.message) ?? "Here's what I found.",
    };
  }

  if (
    reply.action === "resolve_missing_submissions" ||
    reply.action === "resolve_score_range" ||
    reply.action === "find_assignment_by_submission_rate"
  ) {
    const analyticsResponse = buildStructuredAnalyticsResponse(
      reply,
      readString(reply.message),
    );
    if (analyticsResponse) {
      return analyticsResponse;
    }
  }

  if (reply.success === true) {
    const action = readString(reply.action) ?? "action";
    const data = reply.data;
    if (data && typeof data === "object") {
      const record = data as Record<string, unknown>;
      const label = readString(record.name) ?? readString(record.title);
      if (label) {
        return {
          content: `Successfully completed ${formatActionLabel(action)}: ${label}.`,
        };
      }
    }

    return {
      content: `Successfully completed ${formatActionLabel(action)}.`,
    };
  }

  if (readString(reply.summary)) {
    return {
      content: readString(reply.summary)!,
      explanation: readString(reply.explanation),
    };
  }

  if (Array.isArray(reply.students)) {
    return {
      content:
        readString(reply.summary) ??
        `Found ${String(reply.count ?? reply.students.length)} enrolled students.`,
      explanation:
        typeof reply.active_count === "number"
          ? `${reply.active_count} students are currently active.`
          : undefined,
    };
  }

  if (Array.isArray(reply.submissions)) {
    return {
      content:
        readString(reply.summary) ?? "Here is the latest submission summary.",
      explanation: readString(reply.summary),
    };
  }

  if (Array.isArray(reply.courses)) {
    if (reply.courses.length === 0) {
      return { content: "You have no connected courses." };
    }

    const list = reply.courses
      .map((course) => {
        if (!course || typeof course !== "object") {
          return "- Course";
        }

        const record = course as Record<string, unknown>;
        const label =
          record.name ?? record.course_code ?? record.title ?? "Course";
        return `- ${String(label)}`;
      })
      .join("\n");

    return { content: list };
  }

  if (Array.isArray(reply.assignments)) {
    if (reply.assignments.length === 0) {
      return { content: "This course has no assignments yet." };
    }

    const list = reply.assignments
      .map((assignment) => {
        if (!assignment || typeof assignment !== "object") {
          return "- Assignment";
        }

        const record = assignment as Record<string, unknown>;
        const name = readString(record.name) ?? "Untitled assignment";
        const dueDate = formatDueDateForDisplay(
          readString(record.due_at as string | undefined) ?? null,
        );
        const points =
          typeof record.points_possible === "number"
            ? `${record.points_possible} pts`
            : undefined;

        const details = [dueDate, points].filter(Boolean).join(" · ");
        return `- ${name} (${details})`;
      })
      .join("\n");

    return { content: list };
  }

  if (reply.active_course) {
    const activeCourse = reply.active_course as Record<string, unknown>;
    return {
      content: `Active course: ${readString(activeCourse.name) ?? "selected course"}.`,
    };
  }

  if (reply.data) {
    return {
      content: "The action completed successfully.",
    };
  }

  if (readString(reply.message)) {
    return { content: readString(reply.message)! };
  }

  return {
    content:
      "I completed the request, but no additional details were returned.",
  };
}

/** @deprecated Use mapChatReplyToAssistantResponse */
export function mapChatReply(
  reply: Record<string, unknown>,
  isError: boolean,
  conversationId?: number,
): AssistantResponse {
  if (isError) {
    const errorMessage =
      readString(reply.error) ??
      "The assistant is temporarily unavailable. Please try again.";
    throw new ChatReplyMappingError(errorMessage);
  }

  return mapChatReplyToAssistantResponse(reply, false, conversationId);
}
