-- Sales incentive program: monthly target on Staff + the real payout register.

ALTER TABLE "Staff" ADD COLUMN "incentiveMonthlyTarget" INTEGER NOT NULL DEFAULT 50;

CREATE TABLE "SalesIncentiveLedger" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "month" TIMESTAMP(3) NOT NULL,
    "qualifyingBookings" INTEGER NOT NULL,
    "targetAtComputation" INTEGER NOT NULL,
    "incomeBase" INTEGER NOT NULL,
    "incentiveAmount" INTEGER NOT NULL,
    "paidOut" BOOLEAN NOT NULL DEFAULT false,
    "paidUtr" TEXT,
    "paidAt" TIMESTAMP(3),
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesIncentiveLedger_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SalesIncentiveLedger_staffId_month_key" ON "SalesIncentiveLedger"("staffId", "month");

ALTER TABLE "SalesIncentiveLedger" ADD CONSTRAINT "SalesIncentiveLedger_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
