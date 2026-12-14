CREATE TABLE IF NOT EXISTS "acquisition_holdings" (
	"file_id" uuid PRIMARY KEY NOT NULL,
	"provider_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"version" text,
	"content_id" text,
	"offer" jsonb NOT NULL,
	"artwork_ref" text,
	"seen_run" integer DEFAULT 0 NOT NULL,
	"retry_after" timestamp with time zone
);
--> statement-breakpoint
DROP INDEX IF EXISTS "media_files_collection_recent";--> statement-breakpoint
DROP INDEX IF EXISTS "media_files_collection_album";--> statement-breakpoint
DROP INDEX IF EXISTS "media_files_collection_recording";--> statement-breakpoint
ALTER TABLE "acquisition_jobs" ADD COLUMN IF NOT EXISTS "holding_file_id" uuid;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "include_in_collection" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "holdings_run" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "holdings_cursor" text;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "holdings_running" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "holdings_full" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "holdings_checkpoint" text;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "holdings_revision" text;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "holdings_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "holdings_error" text;--> statement-breakpoint
ALTER TABLE "library_roots" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'folder' NOT NULL;--> statement-breakpoint
ALTER TABLE "media_files" ADD COLUMN IF NOT EXISTS "remote" boolean GENERATED ALWAYS AS (source like 'holding:%') STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "media_files" ADD COLUMN IF NOT EXISTS "collected" boolean GENERATED ALWAYS AS (source like 'holding:%' or (missing_since is null and source not like 'provider:%')) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "acquisition_holdings" DROP CONSTRAINT IF EXISTS "acquisition_holdings_file_id_media_files_id_fk";--> statement-breakpoint
ALTER TABLE "acquisition_holdings" ADD CONSTRAINT "acquisition_holdings_file_id_media_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."media_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acquisition_holdings" DROP CONSTRAINT IF EXISTS "acquisition_holdings_provider_id_acquisition_providers_id_fk";--> statement-breakpoint
ALTER TABLE "acquisition_holdings" ADD CONSTRAINT "acquisition_holdings_provider_id_acquisition_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."acquisition_providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "acquisition_holdings_item" ON "acquisition_holdings" USING btree ("provider_id","item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "acquisition_holdings_content" ON "acquisition_holdings" USING btree ("provider_id","content_id") WHERE "acquisition_holdings"."content_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_remote_recording" ON "media_files" USING btree ("recording_id") WHERE "media_files"."remote";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_collection_recent" ON "media_files" USING btree ("added_at","id") WHERE "media_files"."collected";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_collection_album" ON "media_files" USING btree ("album_id","added_at","id") WHERE "media_files"."collected";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_collection_recording" ON "media_files" USING btree ("recording_id","added_at","id") WHERE "media_files"."collected";--> statement-breakpoint
ALTER TABLE "media_files" DROP CONSTRAINT IF EXISTS "media_files_remote_not_present";--> statement-breakpoint
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_remote_not_present" CHECK ("media_files"."source" not like 'holding:%' or "media_files"."missing_since" is not null);