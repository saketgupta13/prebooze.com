-- Callback-reminder notifications (personal, staffId-scoped) + the
-- reminderSentAt dedup flag on both queue tables.

ALTER TABLE "AdminNotification" ADD COLUMN "staffId" TEXT;
ALTER TABLE "AdminNotification" ADD CONSTRAINT "AdminNotification_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Cart" ADD COLUMN "reminderSentAt" TIMESTAMP(3);
ALTER TABLE "CustomerOutreach" ADD COLUMN "reminderSentAt" TIMESTAMP(3);
