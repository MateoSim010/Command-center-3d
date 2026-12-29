ALTER TABLE "agents" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marketing_settings" ADD COLUMN "agents_read_numbers" boolean DEFAULT false NOT NULL;