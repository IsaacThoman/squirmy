ALTER TABLE "acquisition_jobs" ADD COLUMN "tier" text;
--> statement-breakpoint
UPDATE "acquisition_jobs" SET "tier" = 'dolby_atmos' WHERE "spatial" = 'dolby_atmos' AND "tier" IS NULL;
