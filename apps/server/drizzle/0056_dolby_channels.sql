-- AC-3 and E-AC-3 in MP4 were stored with the channel count of their sample entry, which says
-- two whatever the stream holds: provider "Dolby Atmos" files are 5.1. Their count is unknown
-- until they are read again, and a tag version below the current one makes the next scan
-- re-probe them (library/probe.ts reads the stream's own layout now).
UPDATE "media_files" SET "channels" = NULL, "tag_version" = 0, "updated_at" = now()
WHERE lower("codec") IN ('ac3', 'ac-3', 'eac3', 'e-ac-3', 'ec-3', 'ec3') AND ("channels" IS NOT NULL OR "tag_version" <> 0);
