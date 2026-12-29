ALTER TABLE "user_settings" ADD COLUMN "quiet_from" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "quiet_until" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "quiet_time_zone" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "alerts_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "alert_waiting" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "notifications_waiting_idx" ON "notifications" USING btree ("owner_id") WHERE "notifications"."alert_waiting";