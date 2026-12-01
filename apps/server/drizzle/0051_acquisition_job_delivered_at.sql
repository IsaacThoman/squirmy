ALTER TABLE "acquisition_jobs" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
-- A job importing now had its delivery when it last changed state.
UPDATE "acquisition_jobs" SET "delivered_at" = "updated_at" WHERE "status" = 'importing';
