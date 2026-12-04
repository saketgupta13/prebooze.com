-- User.lastLoginPlatform/lastLoginAt: which surface a guest most recently
-- logged in from, see the field's own schema comment.
ALTER TABLE "User" ADD COLUMN "lastLoginPlatform" TEXT;
ALTER TABLE "User" ADD COLUMN "lastLoginAt" TIMESTAMP(3);
