-- Earlier library orphan sweeps deleted MBID-less catalog albums whose cached files had
-- been removed without checking external_ids, merge redirects pointing at them, or
-- collection plays. A dangling external_ids row makes catalog search materialize a deleted
-- album id and fail with a foreign-key violation when setting recordings.album_hint_id.
DELETE FROM "external_ids" "e"
WHERE ("e"."entity_type" = 'artist' AND NOT EXISTS (SELECT 1 FROM "artists" "a" WHERE "a"."id" = "e"."entity_id"))
	OR ("e"."entity_type" = 'album' AND NOT EXISTS (SELECT 1 FROM "albums" "a" WHERE "a"."id" = "e"."entity_id"))
	OR ("e"."entity_type" = 'release' AND NOT EXISTS (SELECT 1 FROM "releases" "r" WHERE "r"."id" = "e"."entity_id"))
	OR ("e"."entity_type" = 'recording' AND NOT EXISTS (SELECT 1 FROM "recordings" "r" WHERE "r"."id" = "e"."entity_id"));--> statement-breakpoint
UPDATE "albums" "a" SET "merged_into_id" = NULL, "updated_at" = now()
WHERE "a"."merged_into_id" IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM "albums" "t" WHERE "t"."id" = "a"."merged_into_id");--> statement-breakpoint
UPDATE "artists" "a" SET "merged_into_id" = NULL, "updated_at" = now()
WHERE "a"."merged_into_id" IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM "artists" "t" WHERE "t"."id" = "a"."merged_into_id");--> statement-breakpoint
UPDATE "recordings" "r" SET "merged_into_id" = NULL, "updated_at" = now()
WHERE "r"."merged_into_id" IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM "recordings" "t" WHERE "t"."id" = "r"."merged_into_id");--> statement-breakpoint
UPDATE "albums" "a" SET "canonical_release_id" = (
	SELECT "r"."id" FROM "releases" "r" WHERE "r"."album_id" = "a"."id" ORDER BY "r"."created_at" LIMIT 1
), "updated_at" = now()
WHERE "a"."canonical_release_id" IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM "releases" "r" WHERE "r"."id" = "a"."canonical_release_id");--> statement-breakpoint
DELETE FROM "collection_plays" "cp"
WHERE ("cp"."entity_type" = 'artist' AND NOT EXISTS (SELECT 1 FROM "artists" "a" WHERE "a"."id" = "cp"."entity_id"))
	OR ("cp"."entity_type" = 'album' AND NOT EXISTS (SELECT 1 FROM "albums" "a" WHERE "a"."id" = "cp"."entity_id"));
