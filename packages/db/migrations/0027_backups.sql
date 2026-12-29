CREATE TABLE "backup_settings" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"schedule" text DEFAULT 'daily' NOT NULL,
	"keep" integer DEFAULT 7 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "backup_settings" ADD CONSTRAINT "backup_settings_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;