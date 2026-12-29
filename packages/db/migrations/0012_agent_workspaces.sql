ALTER TABLE "agent_runs" ADD COLUMN "workspace_resource_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "workspace_branch" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "workspace_base" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "workspace_target" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "workspace_state" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "workspace_changes" jsonb;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "approval_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_workspace_resource_id_project_resources_id_fk" FOREIGN KEY ("workspace_resource_id") REFERENCES "public"."project_resources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE set null ON UPDATE no action;