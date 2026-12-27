ALTER TABLE "Staff" ADD COLUMN "salesQueues" TEXT[] NOT NULL DEFAULT ARRAY['cart', 'customer']::TEXT[];
