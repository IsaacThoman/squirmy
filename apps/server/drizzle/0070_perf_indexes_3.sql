-- Lowercase text array helper for case-insensitive genre GIN lookups.
CREATE OR REPLACE FUNCTION lower_text_array(arr text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$
  SELECT COALESCE(ARRAY(SELECT lower(x) FROM unnest(arr) AS x), '{}'::text[])
$$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artists_genres_lower_gin" ON "artists" USING gin (lower_text_array("genres"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artists_image_asset" ON "artists" USING btree ("image_asset_id") WHERE "artists"."image_asset_id" is not null;--> statement-breakpoint
DROP INDEX IF EXISTS "albums_title_key_trgm";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_genres_lower_gin" ON "albums" USING gin (lower_text_array("genres"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_unenriched" ON "albums" USING btree ("id") WHERE "albums"."enriched_at" is null and "albums"."merged_into_id" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_artwork_asset" ON "albums" USING btree ("artwork_asset_id") WHERE "albums"."artwork_asset_id" is not null;--> statement-breakpoint
DROP INDEX IF EXISTS "recordings_title_key_trgm";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_health_issues" ON "media_files" USING btree ("id") WHERE "media_files"."missing_since" is null and not "media_files"."cached" and "media_files"."health_status" <> 'healthy';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_probe_unfinished" ON "media_files" USING btree ("root_id","probe_stage","id") WHERE "media_files"."probe_stage" < 2 and "media_files"."probe_error" is null and "media_files"."missing_since" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_missing_purge" ON "media_files" USING btree ("missing_since") WHERE "media_files"."missing_since" is not null and not "media_files"."remote";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_low_quality" ON "media_files" USING btree ("id") WHERE "media_files"."missing_since" is null and not "media_files"."cached" and not "media_files"."lossless" and "media_files"."bitrate" > 0 and "media_files"."bitrate" < 192000;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_files_cached_evict" ON "media_files" USING btree ("added_at","id") INCLUDE ("size") WHERE "media_files"."cached" and "media_files"."missing_since" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plays_started_at_unskipped" ON "plays" USING btree ("started_at") WHERE not "plays"."skipped";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shares_recording" ON "shares" USING btree ("recording_id") WHERE "shares"."recording_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shares_album" ON "shares" USING btree ("album_id") WHERE "shares"."album_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "acquisition_jobs_failed_completed" ON "acquisition_jobs" USING btree ("completed_at") WHERE "acquisition_jobs"."status" in ('failed', 'rejected');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "acquisition_offers_resolved" ON "acquisition_offers" USING btree ("resolved_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "similar_mixes_seed" ON "similar_mixes" USING btree ("seed_type","seed_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artist_song_mixes_artist" ON "artist_song_mixes" USING btree ("artist_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scrobble_hearts_recording" ON "scrobble_hearts" USING btree ("recording_id");
