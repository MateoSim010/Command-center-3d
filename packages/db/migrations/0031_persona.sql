ALTER TABLE "user_settings" ADD COLUMN "assistant_name" text DEFAULT 'Jarvis' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "personality" text DEFAULT 'butler' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "persona_notes" text DEFAULT '' NOT NULL;