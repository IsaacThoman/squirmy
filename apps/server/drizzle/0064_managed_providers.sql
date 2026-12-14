ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "adapter_id" text;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "settings" jsonb;--> statement-breakpoint
ALTER TABLE "acquisition_providers" ADD COLUMN IF NOT EXISTS "settings_secret_encrypted" text;