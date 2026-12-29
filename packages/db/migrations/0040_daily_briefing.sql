ALTER TABLE "user_settings" ADD COLUMN "daily_briefing_time" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "daily_briefing_time_zone" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "daily_briefing_speak" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "daily_briefing_last" text;