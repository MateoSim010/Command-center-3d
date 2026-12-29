CREATE TABLE "user_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"theme" text DEFAULT 'dark' NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_owner_idx" ON "audit_events" USING btree ("owner_id","created_at");--> statement-breakpoint
-- Backfill: user actions belong to their actor; failed logins to the targeted account;
-- budget events to the owner recorded in their metadata.
UPDATE "audit_events" SET "owner_id" = "actor_id" WHERE "actor_type" = 'user' AND "actor_id" IS NOT NULL;--> statement-breakpoint
UPDATE "audit_events" SET "owner_id" = "target_id" WHERE "owner_id" IS NULL AND "target_type" = 'user';--> statement-breakpoint
UPDATE "audit_events" SET "owner_id" = "metadata"->>'ownerId' WHERE "owner_id" IS NULL AND "metadata"->>'ownerId' IS NOT NULL;
