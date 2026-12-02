-- An album page now shows the digital release over a CD out the same day, and files
-- fetched from a provider no longer hold a page on the edition it showed when they were
-- fetched (enrichment/canonical.ts and album.ts). A CD can carry versions only the CD has,
-- which no provider can supply, so those tracks stayed gray. Albums showing a release
-- other than a digital one, with no files of the collection, choose their edition again
-- the next time they are opened.
UPDATE "albums" a SET "fetched_at" = NULL
WHERE a."mbid" IS NOT NULL AND a."merged_into_id" IS NULL AND a."detail_level" >= 2 AND a."fetched_at" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "releases" rl WHERE rl."id" = a."canonical_release_id" AND rl."mbid" IS NOT NULL
    AND rl."format" IS DISTINCT FROM 'Digital Media')
  AND NOT EXISTS (SELECT 1 FROM "media_files" f WHERE f."album_id" = a."id" AND f."missing_since" IS NULL AND NOT f."cached");
