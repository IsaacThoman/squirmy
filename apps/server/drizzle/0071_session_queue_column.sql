ALTER TABLE "playback_sessions" ADD COLUMN IF NOT EXISTS "queue" jsonb;
--> statement-breakpoint
ALTER TABLE "detached_sessions" ADD COLUMN IF NOT EXISTS "queue" jsonb;
