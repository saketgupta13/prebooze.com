-- Event.faqs: {q, a}[] FAQ accordion for the hype page. See field comment
-- in schema.
ALTER TABLE "Event" ADD COLUMN "faqs" JSONB;
