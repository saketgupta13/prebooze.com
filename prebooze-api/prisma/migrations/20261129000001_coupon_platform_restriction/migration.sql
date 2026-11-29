-- Coupon.platformRestriction: null = either surface, 'app'/'web' = only
-- that one. Enforced in BookingsService.priceHold (see Coupon.
-- platformRestriction's own schema comment for the full reasoning).
ALTER TABLE "Coupon" ADD COLUMN "platformRestriction" TEXT;
