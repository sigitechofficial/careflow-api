-- RC1 / D2: "Unable to start" before clock-in is saved as an arrival attempt, never as a check-in.
ALTER TYPE "scheduling"."VisitAttendanceEventType" ADD VALUE IF NOT EXISTS 'ARRIVAL_ATTEMPT';
