-- Merged sales-calling status vocabulary — Cart gets its own salesStatus
-- column, same shape/values as CustomerOutreach.status, independent of the
-- older Abandoned Carts admin page's followUpOutcome field.
ALTER TABLE "Cart" ADD COLUMN "salesStatus" TEXT NOT NULL DEFAULT 'New';
