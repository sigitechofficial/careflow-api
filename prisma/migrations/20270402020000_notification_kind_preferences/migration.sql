-- Personal notification choices per kind (NTF-023): muting one kind no longer mutes every alert
-- that happens to share a notification type, and email/text can be chosen per alert.
CREATE TABLE "notifications"."NotificationKindPreference" (
  "userId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
  "soundEnabled" BOOLEAN NOT NULL DEFAULT true,
  "emailEnabled" BOOLEAN,
  "smsEnabled" BOOLEAN,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotificationKindPreference_pkey" PRIMARY KEY ("userId", "kind"),
  CONSTRAINT "NotificationKindPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "identity"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "NotificationKindPreference_kind_idx" ON "notifications"."NotificationKindPreference"("kind");
