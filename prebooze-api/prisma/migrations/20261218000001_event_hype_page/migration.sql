-- Event.isHypePage/heroVideoUrl/featureBullets: reusable marketing landing
-- page for a big event, served at /hype/<slug>. See field comments in schema.
ALTER TABLE "Event" ADD COLUMN "isHypePage" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Event" ADD COLUMN "heroVideoUrl" TEXT;
ALTER TABLE "Event" ADD COLUMN "featureBullets" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
