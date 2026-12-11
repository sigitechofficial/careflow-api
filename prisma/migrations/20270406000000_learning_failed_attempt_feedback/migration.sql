-- LN4: what a carer sees after a failed quiz attempt; null on a course = the organisation's setting.
CREATE TYPE "learning"."LearningFailedAttemptFeedback" AS ENUM ('SCORE_ONLY', 'WRONG_QUESTIONS', 'CORRECT_ANSWERS');

ALTER TABLE "learning"."LearningCourse" ADD COLUMN "failedAttemptFeedback" "learning"."LearningFailedAttemptFeedback";
