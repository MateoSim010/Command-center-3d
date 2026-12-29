ALTER TABLE "marketing_settings" ALTER COLUMN "stats_url" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "marketing_settings" ALTER COLUMN "stats_url" DROP NOT NULL;