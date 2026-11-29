CREATE TABLE "similar_mixes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"seed_type" text NOT NULL,
	"seed_id" uuid NOT NULL,
	"artist_ids" uuid[] NOT NULL,
	"tracks" jsonb NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "similar_mixes" ADD CONSTRAINT "similar_mixes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "similar_mixes_user_seed" ON "similar_mixes" USING btree ("user_id","seed_type","seed_id");--> statement-breakpoint
CREATE INDEX "similar_mixes_opened_at" ON "similar_mixes" USING btree ("opened_at");