CREATE TABLE "workflow_triggers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"resource_id" uuid NOT NULL,
	"file" text NOT NULL,
	"kind" text NOT NULL,
	"cron" text,
	"input" jsonb,
	"timeout_sec" integer NOT NULL,
	"max_attempts" integer DEFAULT 1 NOT NULL,
	"retry_delay_sec" integer DEFAULT 60 NOT NULL,
	"token_hash" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_fired_at" timestamp with time zone,
	"next_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "trigger_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "attempt" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "max_attempts" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "retry_delay_sec" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "retry_of" uuid;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "next_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflow_triggers" ADD CONSTRAINT "workflow_triggers_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_triggers" ADD CONSTRAINT "workflow_triggers_resource_id_project_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."project_resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_triggers_owner_idx" ON "workflow_triggers" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "workflow_triggers_due_idx" ON "workflow_triggers" USING btree ("next_run_at");--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_trigger_id_workflow_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."workflow_triggers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_runs_trigger_idx" ON "workflow_runs" USING btree ("trigger_id");--> statement-breakpoint
CREATE INDEX "workflow_runs_retry_idx" ON "workflow_runs" USING btree ("next_retry_at");