ALTER TABLE "home_picks" ADD COLUMN IF NOT EXISTS "made_for_you_slugs" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sonic_analyses_energy" ON "sonic_analyses" USING btree ("energy") WHERE "sonic_analyses"."energy" is not null and "sonic_analyses"."version" is not null and "sonic_analyses"."error" is null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sonic_analyses_bpm" ON "sonic_analyses" USING btree ("bpm") WHERE "sonic_analyses"."bpm" is not null and "sonic_analyses"."version" is not null and "sonic_analyses"."error" is null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sonic_analyses_danceability" ON "sonic_analyses" USING btree ("danceability") WHERE "sonic_analyses"."danceability" is not null and "sonic_analyses"."version" is not null and "sonic_analyses"."error" is null;
