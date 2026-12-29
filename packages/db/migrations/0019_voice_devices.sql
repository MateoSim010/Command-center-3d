ALTER TABLE "devices" ADD COLUMN "kind" text DEFAULT 'agent' NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "voice_conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_voice_conversation_id_conversations_id_fk" FOREIGN KEY ("voice_conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;