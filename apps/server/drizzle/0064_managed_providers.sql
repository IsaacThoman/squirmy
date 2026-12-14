ALTER TABLE "acquisition_providers" ADD COLUMN "adapter_id" text;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN "settings" jsonb;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN "settings_secret_encrypted" text;