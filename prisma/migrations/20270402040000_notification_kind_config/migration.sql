-- NTF-037/038: alert kinds with a setting of their own (e.g. how many hours before a visit with no carer).
ALTER TABLE "notifications"."NotificationKindSetting" ADD COLUMN "config" JSONB;
