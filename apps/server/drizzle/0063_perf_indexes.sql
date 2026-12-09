-- Acquire the playback and user-data table locks in catalog album merge order.
CREATE INDEX IF NOT EXISTS "playlist_items_recording" ON "playlist_items" USING btree ("recording_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "playlist_items_album" ON "playlist_items" USING btree ("album_id") WHERE "playlist_items"."album_id" is not null;--> statement-breakpoint
DROP INDEX IF EXISTS "plays_user_completed";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plays_album" ON "plays" USING btree ("album_id") WHERE "plays"."album_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plays_user_album" ON "plays" USING btree ("user_id","album_id","started_at") WHERE not skipped and "plays"."album_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plays_user_completed" ON "plays" USING btree ("user_id","started_at","recording_id","album_id") WHERE completed and not skipped and not exclude_from_taste;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "recordings_merged_into" ON "recordings" USING btree ("merged_into_id") WHERE "recordings"."merged_into_id" is not null;--> statement-breakpoint
DROP INDEX IF EXISTS "likes_user_recent";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "likes_user_recent" ON "likes" USING btree ("user_id","entity_type","created_at" DESC NULLS FIRST,"entity_id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ratings_entity" ON "ratings" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wants_entity" ON "wants" USING btree ("entity_type","entity_id");--> statement-breakpoint
DROP INDEX IF EXISTS "collection_plays_user_recent";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "collection_plays_user_recent" ON "collection_plays" USING btree ("user_id","played_at" DESC NULLS FIRST,"entity_id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_merged_into" ON "albums" USING btree ("merged_into_id") WHERE "albums"."merged_into_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_new_releases" ON "albums" USING btree ("release_date" DESC NULLS FIRST,"id") WHERE "albums"."merged_into_id" is null and length("albums"."release_date") >= 7;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artists_merged_into" ON "artists" USING btree ("merged_into_id") WHERE "artists"."merged_into_id" is not null;--> statement-breakpoint
DROP INDEX IF EXISTS "custom_mix_runs_mix_recent";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "custom_mix_runs_mix_recent" ON "custom_mix_runs" USING btree ("mix_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
DROP INDEX IF EXISTS "custom_mixes_user";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "custom_mixes_user" ON "custom_mixes" USING btree ("user_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);
