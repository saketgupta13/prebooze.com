-- Sales-calling program: Staff gets city coverage/targets, User/Cart/Booking
-- get sticky sales attribution, plus two new tables (CustomerOutreach,
-- CallLog) and the round-robin pointer table (CityRotationCursor).

-- AlterTable: Staff
ALTER TABLE "Staff" ADD COLUMN "salesCities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Staff" ADD COLUMN "salesActive" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Staff" ADD COLUMN "callTarget" INTEGER;
ALTER TABLE "Staff" ADD COLUMN "conversionTarget" INTEGER;

-- AlterTable: User
ALTER TABLE "User" ADD COLUMN "salesAttributedToId" TEXT;
ALTER TABLE "User" ADD CONSTRAINT "User_salesAttributedToId_fkey" FOREIGN KEY ("salesAttributedToId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: Cart
ALTER TABLE "Cart" ADD COLUMN "assignedToId" TEXT;
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: Booking
ALTER TABLE "Booking" ADD COLUMN "salesAttributedToId" TEXT;
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_salesAttributedToId_fkey" FOREIGN KEY ("salesAttributedToId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: CustomerOutreach
CREATE TABLE "CustomerOutreach" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "city" TEXT,
    "assignedToId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'New',
    "callAttempts" INTEGER NOT NULL DEFAULT 0,
    "lastCallAt" TIMESTAMP(3),
    "nextFollowUpAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerOutreach_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CustomerOutreach_userId_key" ON "CustomerOutreach"("userId");

ALTER TABLE "CustomerOutreach" ADD CONSTRAINT "CustomerOutreach_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CustomerOutreach" ADD CONSTRAINT "CustomerOutreach_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: CallLog
CREATE TABLE "CallLog" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "cartId" TEXT,
    "customerOutreachId" TEXT,
    "outcome" TEXT NOT NULL,
    "note" TEXT,
    "calledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CallLog_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "CallLog" ADD CONSTRAINT "CallLog_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CallLog" ADD CONSTRAINT "CallLog_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CallLog" ADD CONSTRAINT "CallLog_customerOutreachId_fkey" FOREIGN KEY ("customerOutreachId") REFERENCES "CustomerOutreach"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: CityRotationCursor
CREATE TABLE "CityRotationCursor" (
    "id" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "queueType" TEXT NOT NULL,
    "lastAssignedStaffId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CityRotationCursor_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CityRotationCursor_city_queueType_key" ON "CityRotationCursor"("city", "queueType");
