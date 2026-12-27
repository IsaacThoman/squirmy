CREATE TABLE IF NOT EXISTS "custom_mix_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"mix_id" uuid NOT NULL,
	"artist_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"tracks" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "custom_mixes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"config" jsonb NOT NULL,
	"schedule" jsonb NOT NULL,
	"artist_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"tracks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plays" ADD COLUMN IF NOT EXISTS "exclude_from_taste" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'custom_mix_runs_mix_id_custom_mixes_id_fk') THEN
		ALTER TABLE "custom_mix_runs" ADD CONSTRAINT "custom_mix_runs_mix_id_custom_mixes_id_fk" FOREIGN KEY ("mix_id") REFERENCES "public"."custom_mixes"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'custom_mixes_user_id_users_id_fk') THEN
		ALTER TABLE "custom_mixes" ADD CONSTRAINT "custom_mixes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "custom_mix_runs_mix_recent" ON "custom_mix_runs" USING btree ("mix_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "custom_mixes_user" ON "custom_mixes" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "custom_mixes_next_run" ON "custom_mixes" USING btree ("next_run_at") WHERE "custom_mixes"."next_run_at" is not null;--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public' AND table_name = 'playlists' AND column_name = 'rules'
	) THEN
		-- Keep playlist IDs and dependent rows. The old rules were evaluated on
		-- demand and cannot be reconstructed from stored playlist items.
		IF EXISTS (SELECT 1 FROM "playlists" WHERE "rules" IS NOT NULL) THEN
			CREATE TABLE "legacy_smart_playlist_rules" (
				"playlist_id" uuid PRIMARY KEY REFERENCES "playlists"("id") ON DELETE CASCADE,
				"rules" jsonb NOT NULL
			);
			INSERT INTO "legacy_smart_playlist_rules" ("playlist_id", "rules")
				SELECT "id", "rules" FROM "playlists" WHERE "rules" IS NOT NULL;
		END IF;
		ALTER TABLE "playlists" DROP COLUMN "rules";
	END IF;
END $$;
