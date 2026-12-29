CREATE TABLE "self_change_config" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"repository_id" uuid,
	"check_task" text,
	"auto_merge" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "self_change" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "self_decision" jsonb;--> statement-breakpoint
ALTER TABLE "self_change_config" ADD CONSTRAINT "self_change_config_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "self_change_config" ADD CONSTRAINT "self_change_config_repository_id_project_resources_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."project_resources"("id") ON DELETE set null ON UPDATE no action;