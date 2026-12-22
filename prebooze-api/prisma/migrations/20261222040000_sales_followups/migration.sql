-- Sales-calling follow-ups: reassignment audit log + admin-editable
-- no-city-fallback and incentive rate/bracket config.

CREATE TABLE "SalesReassignmentLog" (
    "id" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "fromStaffId" TEXT,
    "toStaffId" TEXT NOT NULL,
    "reassignedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SalesReassignmentLog_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "PlatformSettings" ADD COLUMN "salesNoCityFallbackCity" TEXT NOT NULL DEFAULT 'Nagpur';
ALTER TABLE "PlatformSettings" ADD COLUMN "salesIncentiveLowRate" DOUBLE PRECISION NOT NULL DEFAULT 0.005;
ALTER TABLE "PlatformSettings" ADD COLUMN "salesIncentiveHighRate" DOUBLE PRECISION NOT NULL DEFAULT 0.01;
ALTER TABLE "PlatformSettings" ADD COLUMN "salesIncentiveBracketLow" INTEGER NOT NULL DEFAULT 6;
ALTER TABLE "PlatformSettings" ADD COLUMN "salesIncentiveBracketHigh" INTEGER NOT NULL DEFAULT 10;
