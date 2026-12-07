CREATE TABLE IF NOT EXISTS "acquisition_peer_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "acquisition_provider_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"peer_key_id" uuid NOT NULL,
	"downstream_job_id" uuid NOT NULL,
	"offer_id" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"reason" text,
	"delivery_upload_url" text NOT NULL,
	"delivery_complete_url" text NOT NULL,
	"delivery_token_encrypted" text,
	"upstream_job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "acquisition_provider_offers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"peer_key_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "acquisition_jobs" ADD COLUMN IF NOT EXISTS "peer_key_id" uuid;--> statement-breakpoint
ALTER TABLE "acquisition_jobs" ADD COLUMN IF NOT EXISTS "peer_chain" jsonb;--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'acquisition_provider_jobs_peer_key_id_acquisition_peer_keys_id_fk') THEN
		ALTER TABLE "acquisition_provider_jobs" ADD CONSTRAINT "acquisition_provider_jobs_peer_key_id_acquisition_peer_keys_id_fk" FOREIGN KEY ("peer_key_id") REFERENCES "public"."acquisition_peer_keys"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'acquisition_provider_jobs_upstream_job_id_acquisition_jobs_id_fk') THEN
		ALTER TABLE "acquisition_provider_jobs" ADD CONSTRAINT "acquisition_provider_jobs_upstream_job_id_acquisition_jobs_id_fk" FOREIGN KEY ("upstream_job_id") REFERENCES "public"."acquisition_jobs"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'acquisition_provider_offers_peer_key_id_acquisition_peer_keys_id_fk') THEN
		ALTER TABLE "acquisition_provider_offers" ADD CONSTRAINT "acquisition_provider_offers_peer_key_id_acquisition_peer_keys_id_fk" FOREIGN KEY ("peer_key_id") REFERENCES "public"."acquisition_peer_keys"("id") ON DELETE cascade ON UPDATE no action;
	END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "acquisition_peer_keys_token_hash" ON "acquisition_peer_keys" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "acquisition_provider_jobs_peer_downstream" ON "acquisition_provider_jobs" USING btree ("peer_key_id","downstream_job_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "acquisition_provider_jobs_status" ON "acquisition_provider_jobs" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "acquisition_provider_offers_expires" ON "acquisition_provider_offers" USING btree ("expires_at");--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'acquisition_jobs_peer_key_id_acquisition_peer_keys_id_fk') THEN
		ALTER TABLE "acquisition_jobs" ADD CONSTRAINT "acquisition_jobs_peer_key_id_acquisition_peer_keys_id_fk" FOREIGN KEY ("peer_key_id") REFERENCES "public"."acquisition_peer_keys"("id") ON DELETE set null ON UPDATE no action;
	END IF;
END $$;
