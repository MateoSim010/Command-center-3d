ALTER TABLE "integrations" ALTER COLUMN "url" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "device_id" uuid;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "local_server" text;--> statement-breakpoint
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;