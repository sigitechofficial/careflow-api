import { LearningQuestionType } from '@prisma/client';

/** LN4: what a carer sees after a failed quiz attempt. */
export type FailedAttemptFeedbackMode =
  | 'SCORE_ONLY'
  | 'WRONG_QUESTIONS'
  | 'CORRECT_ANSWERS';

export const FAILED_ATTEMPT_FEEDBACK_MODES: readonly FailedAttemptFeedbackMode[] =
  ['SCORE_ONLY', 'WRONG_QUESTIONS', 'CORRECT_ANSWERS'];

export type FailedAttemptFeedback = {
  mode: FailedAttemptFeedbackMode;
  questions: {
    questionId: string;
    /** null: a written answer, never auto-marked (waiting for marking). */
    correct: boolean | null;
    /** Only under CORRECT_ANSWERS, and only for option questions. */
    correctOptionIds?: string[];
  }[];
};

function isWritten(type: LearningQuestionType): boolean {
  return (
    type === LearningQuestionType.SHORT_TEXT ||
    type === LearningQuestionType.LONG_TEXT
  );
}

/** The course's own setting wins; otherwise the organisation's; anything unknown is SCORE_ONLY. */
export function resolveFailedAttemptFeedbackMode(
  course: string | null | undefined,
  organisation: string | null | undefined,
): FailedAttemptFeedbackMode {
  for (const v of [course, organisation]) {
    if (v && (FAILED_ATTEMPT_FEEDBACK_MODES as readonly string[]).includes(v)) {
      return v as FailedAttemptFeedbackMode;
    }
  }
  return 'SCORE_ONLY';
}

/**
 * Null when the attempt passed or the mode is SCORE_ONLY. Otherwise every question in quiz order;
 * an option question with no answer counts as not right. Answers are only ever sent under
 * CORRECT_ANSWERS.
 */
export function buildFailedAttemptFeedback(input: {
  mode: FailedAttemptFeedbackMode;
  passed: boolean;
  questions: {
    id: string;
    questionType: LearningQuestionType;
    options: { id: string; isCorrect: boolean }[];
  }[];
  answers: { questionId: string; isCorrect: boolean | null }[];
}): FailedAttemptFeedback | null {
  if (input.passed || input.mode === 'SCORE_ONLY') return null;
  const marked = new Map(input.answers.map((a) => [a.questionId, a.isCorrect]));
  return {
    mode: input.mode,
    questions: input.questions.map((q) => {
      if (isWritten(q.questionType)) return { questionId: q.id, correct: null };
      return {
        questionId: q.id,
        correct: marked.get(q.id) === true,
        ...(input.mode === 'CORRECT_ANSWERS'
          ? {
              correctOptionIds: q.options
                .filter((o) => o.isCorrect)
                .map((o) => o.id),
            }
          : {}),
      };
    }),
  };
}
