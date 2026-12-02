-- Lyric search ranks by where the query's words stand in each candidate; a stored vector
-- spares parsing every candidate's text again. The index moves to the column.
DROP INDEX IF EXISTS "lyrics_search";--> statement-breakpoint
ALTER TABLE "lyrics" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', search_lyric_text(plain, synced))) STORED;--> statement-breakpoint
-- An empty table is cheap to index. A populated one is left to the catalog-index.upgrade
-- worker, which builds the index concurrently (as 0033 does for the first lyric index).
DO $$
DECLARE populated boolean;
BEGIN
  LOCK TABLE lyrics IN SHARE MODE NOWAIT;
  SELECT EXISTS (SELECT 1 FROM lyrics) INTO populated;
  IF NOT populated THEN
    CREATE INDEX "lyrics_search" ON "lyrics" USING gin ("search_vector") WHERE NOT "instrumental";
  END IF;
EXCEPTION WHEN lock_not_available THEN
  NULL;
END $$;
