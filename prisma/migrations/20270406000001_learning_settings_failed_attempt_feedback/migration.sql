-- LN4: the organisation's default for what a carer sees after a failed quiz attempt (Learning settings).
ALTER TABLE "learning"."LearningSettings" ADD COLUMN "defaultFailedAttemptFeedback" "learning"."LearningFailedAttemptFeedback" NOT NULL DEFAULT 'SCORE_ONLY';
