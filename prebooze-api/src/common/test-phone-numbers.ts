// Real phone numbers the team itself uses for testing (OTP checks, booking
// flow QA, etc.) — never real guests, so they should never get a real
// "you forgot your cart" nudge, a real sales-calling assignment, or count
// toward any guest-facing metric. Exact strings match normalizePhone's
// output shape ("+91 XXXXXXXXXX"). Single shared list — was duplicated
// ad hoc in carts.service.ts before the sales-calling program needed the
// exact same exclusion, which is exactly the kind of drift a shared
// constant avoids.
export const TEST_PHONE_NUMBERS = ['+91 9579573727', '+91 8788003601', '+91 9325873823'];
