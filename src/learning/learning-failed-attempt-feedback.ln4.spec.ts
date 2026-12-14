import { LearningQuestionType } from '@prisma/client';
import {
  buildFailedAttemptFeedback,
  resolveFailedAttemptFeedbackMode,
} from './learning-failed-attempt-feedback.util';

/** LN4: what a carer sees after a failed quiz attempt (course setting, else the organisation's). */
describe('LN4 failed-attempt feedback', () => {
  const questions = [
    {
      id: 'q1',
      questionType: LearningQuestionType.SINGLE_CHOICE,
      options: [
        { id: 'a', isCorrect: false },
        { id: 'b', isCorrect: true },
      ],
    },
    {
      id: 'q2',
      questionType: LearningQuestionType.MULTIPLE_CHOICE,
      options: [
        { id: 'c', isCorrect: true },
        { id: 'd', isCorrect: true },
      ],
    },
    { id: 'q3', questionType: LearningQuestionType.SHORT_TEXT, options: [] },
    {
      id: 'q4',
      questionType: LearningQuestionType.TRUE_FALSE,
      options: [
        { id: 't', isCorrect: true },
        { id: 'f', isCorrect: false },
      ],
    },
  ];
  const answers = [
    { questionId: 'q1', isCorrect: false },
    { questionId: 'q2', isCorrect: true },
    { questionId: 'q3', isCorrect: null },
    // q4 left unanswered
  ];

  it('the course setting wins; otherwise the organisation; unknown means score only', () => {
    expect(
      resolveFailedAttemptFeedbackMode('CORRECT_ANSWERS', 'WRONG_QUESTIONS'),
    ).toBe('CORRECT_ANSWERS');
    expect(resolveFailedAttemptFeedbackMode(null, 'WRONG_QUESTIONS')).toBe(
      'WRONG_QUESTIONS',
    );
    expect(resolveFailedAttemptFeedbackMode(null, null)).toBe('SCORE_ONLY');
    expect(resolveFailedAttemptFeedbackMode('NONSENSE', undefined)).toBe(
      'SCORE_ONLY',
    );
  });

  it('nothing extra on a pass or under score only', () => {
    expect(
      buildFailedAttemptFeedback({
        mode: 'CORRECT_ANSWERS',
        passed: true,
        questions,
        answers,
      }),
    ).toBeNull();
    expect(
      buildFailedAttemptFeedback({
        mode: 'SCORE_ONLY',
        passed: false,
        questions,
        answers,
      }),
    ).toBeNull();
  });

  it('which questions were wrong: quiz order, no answers, written answers waiting for marking', () => {
    expect(
      buildFailedAttemptFeedback({
        mode: 'WRONG_QUESTIONS',
        passed: false,
        questions,
        answers,
      }),
    ).toEqual({
      mode: 'WRONG_QUESTIONS',
      questions: [
        { questionId: 'q1', correct: false },
        { questionId: 'q2', correct: true },
        { questionId: 'q3', correct: null },
        { questionId: 'q4', correct: false },
      ],
    });
  });

  it('the correct answers: right options for option questions only', () => {
    const fb = buildFailedAttemptFeedback({
      mode: 'CORRECT_ANSWERS',
      passed: false,
      questions,
      answers,
    });
    expect(fb?.questions).toEqual([
      { questionId: 'q1', correct: false, correctOptionIds: ['b'] },
      { questionId: 'q2', correct: true, correctOptionIds: ['c', 'd'] },
      { questionId: 'q3', correct: null },
      { questionId: 'q4', correct: false, correctOptionIds: ['t'] },
    ]);
  });
});
